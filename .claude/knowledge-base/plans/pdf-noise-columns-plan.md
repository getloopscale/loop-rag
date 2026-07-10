---
slug: pdf-noise-columns
milestone_id: M1
created_at: 2026-07-10
goal: Add coordinate-aware PDF cleanup (running-header/footer removal + multi-column reading order) to the unpdf loader as pure TS over the existing unpdf dep, measured by `pnpm --filter @usetheo/rag test` green with new mock-free algorithm unit tests AND a non-negative recall@k delta proven by the M0 eval harness on a real multi-column financial-PDF corpus.
---

# Plan: Cheap PDF quality wins — header/footer noise removal + multi-column reading order (M1)

> **Version 1.0** — The unpdf loader extracts text per page with `unpdf.extractText` — no coordinates,
> so repeated running headers/footers pollute every chunk and multi-column pages linearize in wrong
> glyph order (Unstract PDF-hell #4 + #2). This plan adds two pure-TS coordinate-aware cleanups over the
> `TextItem[]` the EXISTING unpdf/pdfjs dep already exposes (`extractTextItems` — verified in-tree) —
> **zero new dependency** — wired behind an injectable seam like the existing `extractImages`/`recognize`,
> and proven by the M0 eval harness (non-negative recall@k delta on real 10-K PDFs).

## Goal

> Add `stripRunningHeaders` + `orderReadingColumns` pure functions and wire them into `createUnpdfLoader`
> via an injectable `extractTextItems` seam, measured by `pnpm --filter @usetheo/rag test` green with new
> mock-free algorithm unit tests AND a non-negative recall@k delta proven by the M0 eval harness on a real
> multi-column financial-PDF corpus.

## Context

ROADMAP-v3 M1 (`ROADMAP-v3.md`) — the first eligible milestone after M0 (eval harness, shipped rc.62).
The discovery blueprint `.claude/knowledge-base/discoveries/blueprints/pdf-noise-columns-blueprint.md`
(SHIPPABLE_WITH_CAVEATS 89) confirmed the coordinate source in our tree (`unpdf.extractTextItems` →
pdfjs `TextItem` `{str, transform, width, height, hasEOL}`) and specified the two algorithms
(running-header detection by cross-page y-band repetition; multi-column ordering by x-gap clustering),
both pure-TS, zero new dep (Rule 9). The gap analysis
(`.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md`) named these the two most
common PDF gaps we lack. M0's harness is the acceptance oracle (ROADMAP-v3 north-star: no quality claim
ships without a golden-set number).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/loaders/pdf-layout.ts` (NEW) | 0 | — | (NEW) pure `stripRunningHeaders` + `orderReadingColumns` over a minimal `PdfTextItem` | pure, deterministic, no I/O; single-column no-op; conservative thresholds |
| `packages/core/src/domain/loaders/pdf-layout.test.ts` (NEW) | 0 | — | (NEW) mock-free RED tests for both algorithms + negative cases | synthetic `PdfTextItem` fixtures; no live PDF |
| `packages/core/src/domain/loaders/unpdf-loader.ts` | ~130 | (current) | unpdf PDF loader; injects `extractImages`/`recognize`/`textOnly`/`maxImages` (`:44-48`) | per-page yield, chunkIndex monotonic, empty→LoaderError, fail-soft images |
| `packages/core/src/domain/loaders/unpdf-loader.test.ts` | (current) | (current) | unpdf loader unit tests | existing behavior unchanged when new seam absent |
| `packages/core/tests/integration/loaders/pdf-layout.integration.test.ts` (NEW) | 0 | — | (NEW) real-PDF integration: extractTextItems over r2r 10-Ks → cleanup produces text | gated pattern (real fixture); asserts cleanup, not exact bytes |
| `packages/core/eval/fixtures/pdf-corpus/` (NEW) | 0 | — | (NEW) labeled corpus over r2r `uber_2021.pdf`/`lyft_2021.pdf` for the M0 recall delta | gold by document_id; honest seed |
| `CHANGELOG.md` | (current) | (current) | public contract | `[Unreleased] § Added` entry |

### Current callers / dependents

- **Symbol:** `createUnpdfLoader` (`packages/core/src/domain/loaders/unpdf-loader.ts:41`) — consumed by the loader registry (`MIME_TO_LOADER` in `packages/api/src/server/ingest/file-to-text.ts`). Adding an optional `extractTextItems` seam + applying cleanup is backward-compatible (default preserves current text-only extraction shape).
- **Symbol:** `unpdf.extractTextItems` (`node_modules/.pnpm/unpdf@1.6.2_*/…/unpdf/dist/index.d.ts:123`) — the coordinate source (existing dep).
- **Symbol:** pdfjs `TextItem` (`node_modules/.pnpm/pdfjs-dist@5.6.205/…/types/src/display/api.d.ts:328`) — `str`/`transform`/`width`/`height`/`hasEOL`; mapped into our own `PdfTextItem` (DIP — the domain does not import pdfjs types).
- **Symbol:** `@usetheo/rag/eval` `eval:live` (`packages/core/eval/run-live.ts`) — the recall-delta oracle.
- **External:** none. This is an internal loader change; no `/v1` route, SDK, or OpenAPI surface added.

### Domain glossary

- **running header/footer** — text repeated at the same top/bottom y-band across many pages (page numbers, doc title) — noise that pollutes chunks.
- **reading order** — the human left-to-right, top-to-bottom order; multi-column pages need x-clustering because pdfjs emits glyphs in stream order, not reading order.
- **PdfTextItem** — our minimal coordinate shape `{ str, x, y, width, height, hasEOL }`, mapped from pdfjs `TextItem` (`transform[4]`=x, `transform[5]`=y) so the domain does not depend on pdfjs types (DIP).
- **recall@k delta** — the M0-harness recall difference (cleaned loader − current loader) on the labeled PDF corpus; acceptance = ≥ 0.

### Architecture boundaries affected

- New pure module `pdf-layout.ts` in the domain — depends only on our `PdfTextItem` interface (no pdfjs/unpdf import). The mapping pdfjs `TextItem` → `PdfTextItem` happens in `unpdf-loader.ts` (the adapter/composition boundary — `rules/architecture.md § 2`). Domain stays pure + deterministically testable.

## Prior Art & Related Work

- Blueprint `.claude/knowledge-base/discoveries/blueprints/pdf-noise-columns-blueprint.md` — the coordinate API + both algorithms + the build-vs-buy verdict (implement in-house, Rule 9).
- Injectable-seam precedent: `packages/core/src/domain/loaders/unpdf-loader.ts:44-48` (`extractImages`/`recognize` injected for deterministic tests) — M1 adds `extractTextItems` the same way.
- M0 eval harness `packages/core/src/domain/eval/run-live.ts` — the recall-delta acceptance oracle.
- Real fixtures: `.claude/knowledge-base/references/r2r/py/core/examples/data/uber_2021.pdf` + `lyft_2021.pdf` (multi-column, header-noisy 10-Ks).

## Objective

Turn the digital-PDF path from "glyph-order text with header noise" into "reading-order text, headers
stripped" — pure-TS over the existing dep, backward-compatible, with the gain measured by M0.

## ADRs

### D1 — Own `PdfTextItem` interface; map pdfjs `TextItem` at the loader boundary (DIP)
**Decision:** the pure algorithms operate on our `PdfTextItem` (`{str,x,y,width,height,hasEOL}`); the
loader maps pdfjs `TextItem.transform[4/5]` → x/y.
**Rationale:** keeps `pdf-layout.ts` free of pdfjs types (DIP — `rules/architecture.md § 2`), so it is a
pure, deterministically-testable domain module (no PDF needed).
**Alternatives rejected:** import pdfjs `TextItem` into the domain (couples domain to the driver type —
leaky abstraction); operate on raw strings (loses the coordinates the whole feature needs).

### D2 — Conservative thresholds; single-column + short-doc are no-ops
**Decision:** header repetition threshold ≥ 0.5 of pages AND ≥ 3 pages absolute; column split only on an
x-gap > ~8× median char width; a page with no significant x-gap is a pass-through.
**Rationale:** the dangerous failure is over-stripping body text or mis-splitting a single column. Conservative
thresholds make false positives rare (blueprint § Techniques). Correctness > aggressiveness.
**Alternatives rejected:** aggressive stripping (risks losing body text — worse than the noise it removes);
ML layout model (Rule 9 — over-engineering; that is M4/docling, demand-gated).

### D3 — Cleanup is opt-in-safe: default path preserves current output shape
**Decision:** the loader still yields one chunk per page with the same meta; only the page TEXT is now
coordinate-cleaned. When `extractTextItems` is unavailable/throws, fall back to the current `extractText`
path (fail-soft, no regression).
**Rationale:** backward compatibility (existing callers + tests unchanged); a coordinate-extraction failure
must degrade to today's behavior, never fail the text path (mirrors the existing image fail-soft).
**Alternatives rejected:** hard-require coordinates (would break on PDFs pdfjs can't position — regression).

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| R1 | Over-stripping: body text mistaken for a running header → lost content. | HIGH | Threshold ≥ 0.5 pages AND ≥ 3 pages; single-occurrence lines never stripped; unit + negative tests; M0 recall delta must be ≥ 0 (a drop blocks the ship). | plan author |
| R2 | Column mis-split: a single-column page split into wrong columns → scrambled text. | HIGH | Split only on a large x-gap; single-column → no-op; unit test asserts single-column pass-through. | plan author |
| R3 | `extractTextItems` shape/behavior differs from the `.d.ts` at runtime. | MEDIUM | Injectable seam + a fallback to `extractText` on failure (D3); the integration test exercises the real API against real PDFs. | plan author |
| R4 | The gain is corpus-dependent (may be ~0 on clean single-column PDFs). | LOW | Acceptance is **non-negative** delta (never regress); the corpus is the multi-column header-noisy 10-Ks where the gain is expected; honest if delta ≈ 0 on clean docs. | plan author |

## Unresolved Questions

- Exact threshold values (y-band %, x-gap factor) — start with the blueprint defaults; tune only if the M0
  recall delta or unit tests show a false positive/negative. Not a blocker (configurable constants).
- Whether to also merge hyphenated line-breaks — deferred (YAGNI; not one of the two named gaps).

## Dependency Graph

```
Phase 1 (pure pdf-layout algorithms + tests) ─→ Phase 2 (wire into loader + integration + M0 proof) ─→ Phase 3 (integration validation)
```

Phase 2 depends on Phase 1 (the loader calls the pure functions). Phase 3 validates the chain.

## Dependencies

No new runtime or dev dependencies. Reused (already declared):

| Dependency | Version | Rung (parsimony) | Why reused |
|---|---|---|---|
| `unpdf` | 1.6.2 | Rung 4 (installed) | `extractTextItems` gives the coordinates — no layout lib needed (Rule 9) |
| `pdfjs-dist` | 5.6.205 | Rung 4 (transitive via unpdf) | `TextItem` shape; not imported directly (mapped at the boundary) |
| `@usetheo/rag/eval` | in-repo | Rung 4 | the recall-delta oracle (M0) |

`/deps-audit` scope: zero new declared dependencies → no CVE surface added.

## Phase 1: Pure coordinate-aware algorithms

### T1.1 — `pdf-layout.ts` — `stripRunningHeaders` + `orderReadingColumns` (pure)

#### Objective
Two pure functions over `PdfTextItem` implementing the blueprint algorithms, with conservative thresholds.

#### Why this step (action + reasoning — ReAct discipline)
1. **Action** — add `pdf-layout.ts` (pure) + `pdf-layout.test.ts`; define `PdfTextItem`.
2. **Why necessary now** — the pure algorithms are the core value and the only part that must be
   deterministic; isolating them (D1) lets us unit-test every edge/negative case without a PDF, before the
   loader wiring. They precede Phase 2 because the loader calls them.

#### Evidence
- `.claude/knowledge-base/discoveries/blueprints/pdf-noise-columns-blueprint.md` § Coverage Corner 4 (the two algorithms + thresholds).
- `packages/core/src/domain/loaders/unpdf-loader.ts:44-48` — the seam style to match.

#### Files to edit
- `packages/core/src/domain/loaders/pdf-layout.ts` (NEW).
- `packages/core/src/domain/loaders/pdf-layout.test.ts` (NEW).

#### Deep file dependency analysis
- Depends only on the new `PdfTextItem` interface — no pdfjs/unpdf import (DIP). Consumed by `unpdf-loader.ts` (Phase 2) + its own test.

#### Deep Dives
- Invariants: pure, deterministic; single-column page → `orderReadingColumns` is order-preserving no-op; a line appearing on < threshold pages is NEVER stripped; empty input → empty output (no throw).

#### Pseudo-code / Signatures
```ts
export interface PdfTextItem { str: string; x: number; y: number; width: number; height: number; hasEOL: boolean; }
export function stripRunningHeaders(pages: readonly (readonly PdfTextItem[])[], opts?: { minPageFraction?: number; minPages?: number }): PdfTextItem[][];
export function orderReadingColumns(items: readonly PdfTextItem[], opts?: { columnGapFactor?: number }): PdfTextItem[];
export function itemsToText(items: readonly PdfTextItem[]): string; // reading-order join with hasEOL/y-gap newlines
```

#### TDD
RED tests in `pdf-layout.test.ts` (mock-free) BEFORE implementation. Representative shapes:
`RED: test_strip_running_headers_removes_repeated_top_line` asserts `expect(cleaned).not.toContain('CONFIDENTIAL')`;
`RED: test_strip_keeps_single_occurrence_body_text` asserts `expect(cleaned).toContain('unique clause')`;
`RED: test_order_reading_columns_two_columns` asserts `expect(ordered).toEqual(leftThenRight)`;
`RED: test_order_single_column_is_noop` asserts `expect(orderReadingColumns(single)).toEqual(single)`.
- `test_strip_running_headers_removes_repeated_top_line` — a top-band line on ≥ 3 of 4 pages → stripped.
- `test_strip_keeps_single_occurrence_body_text` — a top-band line on 1 page → kept.
- `test_strip_removes_page_numbers` — "Page 3"/"3 of 10" numeric bands → stripped even if text differs.
- `test_strip_short_doc_never_strips` — 2-page doc → nothing stripped (< 3 pages).
- `test_order_reading_columns_two_columns` — items interleaved by stream order → reordered left-col (top→bottom) then right-col.
- `test_order_single_column_is_noop` — no x-gap → order preserved.
- `test_empty_input_no_throw` — `stripRunningHeaders([])` → `[]`; `orderReadingColumns([])` → `[]`.

#### Concurrency tests
(none — single-threaded) — pure functions, no async, no shared state.

#### Acceptance Criteria
- `pnpm --filter @usetheo/rag test` exits 0 with the 7 new `pdf-layout.test.ts` cases passing.
- `pdf-layout.ts` imports no pdfjs/unpdf: `grep -cE "pdfjs|unpdf" packages/core/src/domain/loaders/pdf-layout.ts` returns 0.
- `wc -l packages/core/src/domain/loaders/pdf-layout.ts` reports < 200.

#### DoD
- `pnpm --filter @usetheo/rag test` green; `typecheck` + `lint` clean.

## Phase 2: Wire into the unpdf loader + prove the gain

### T2.1 — inject `extractTextItems`, apply cleanup, integration test + M0 recall-delta corpus

#### Objective
Wire the pure cleanup into `createUnpdfLoader` behind an injectable `extractTextItems` seam (with a
fail-soft fallback to `extractText`), prove it against real PDFs, and prove a non-negative recall@k delta
via the M0 harness.

#### Why this step (action + reasoning — ReAct discipline)
1. **Action** — add the injectable seam + map pdfjs `TextItem`→`PdfTextItem`, run per-page cleanup, yield
   cleaned text; add the integration test + the labeled corpus; update CHANGELOG.
2. **Why necessary now** — this is the wiring triad: **caller** (the loader applies the cleanup on the
   production ingest path), **integration test** (real unpdf `extractTextItems` over real PDFs), **runtime
   observable** (the M0 recall@k delta on the corpus). It follows Phase 1 because it calls the pure fns.

#### Evidence
- `packages/core/src/domain/loaders/unpdf-loader.ts:41-90` — the loader to extend (injection + per-page yield).
- `node_modules/.pnpm/unpdf@1.6.2_*/…/unpdf/dist/index.d.ts:123` — `extractTextItems`.
- `packages/core/tests/integration/eval/eval-live.integration.test.ts` — the M0 integration precedent.

#### Files to edit
- `packages/core/src/domain/loaders/unpdf-loader.ts` — add `extractTextItems` option + apply cleanup + fallback.
- `packages/core/src/domain/loaders/unpdf-loader.test.ts` — unit test the seam (injected stub items → cleaned text; fallback on throw).
- `packages/core/tests/integration/loaders/pdf-layout.integration.test.ts` (NEW) — real unpdf over a committed PDF → cleanup produces reading-order, header-stripped text.
- `packages/core/eval/fixtures/pdf-corpus/labeled-corpus.json` (NEW) — gold-by-document_id over `uber_2021.pdf`/`lyft_2021.pdf`.
- `CHANGELOG.md` — `[Unreleased] § Added`.

#### Deep file dependency analysis
- `unpdf-loader.ts` gains the mapping + cleanup call (Phase 1 fns); the registry (`file-to-text.ts`) is unchanged (same loader factory, backward-compatible). Integration test imports the real unpdf + a committed PDF.

#### Deep Dives
- Invariants: default output shape unchanged (one chunk/page, same meta); coordinate-extraction failure → fall back to `extractText` (D3, fail-soft, observable); `textOnly` fast tier still skips OCR but now also benefits from cleaned text.

#### Concurrency tests
(none — single-threaded) — the loader is a sequential async generator; no shared mutable state across pages.

#### Failure scenarios (see `## Failure scenarios`)
Covered: `extractTextItems` throws / returns malformed shape → fall back to `extractText` (no regression, observable warn).

#### TDD
RED tests BEFORE implementation. Representative shapes:
`RED: test_loader_applies_column_and_header_cleanup` asserts injected multi-column items with a repeated header yield reading-order text without the header;
`RED: test_loader_falls_back_to_extractText_on_items_failure` asserts a throwing `extractTextItems` still yields text via `extractText`.
Integration (`pdf-layout.integration.test.ts`, gated real PDF):
- `test_real_pdf_extractTextItems_produces_cleaned_text` — over a committed multi-column PDF, the loader yields non-empty per-page text and the known running header does not appear in the body chunks.
M0 proof (documented; run via `eval:live` on the corpus):
- non-negative recall@k delta (cleaned vs. current) on `uber_2021.pdf`/`lyft_2021.pdf` — a drop BLOCKS the ship (R1/R4).

#### Acceptance Criteria
- `pnpm --filter @usetheo/rag test` exits 0 including the 2 new loader seam/fallback cases in `unpdf-loader.test.ts`.
- `pnpm --filter @usetheo/rag test:integration` exits 0 for `pdf-layout.integration.test.ts`, and the test `describe.skipIf`s cleanly when its PDF-fixture gate is unmet.
- `grep -cE "from 'pdfjs|import.*pdfjs" packages/core/src/domain/loaders/pdf-layout.ts` returns 0 (boundary preserved).
- `grep -c "extractText" packages/core/src/domain/loaders/unpdf-loader.ts` returns ≥ 1 (fallback path retained, D3).
- The `eval:live` run over the labeled corpus records a recall@k delta ≥ 0 in the integration-validation evidence (a negative delta blocks the ship, R1/R4).

#### DoD
- `pnpm --filter @usetheo/rag test` + `test:integration` (where gated) green; `typecheck` + `lint` clean.
- `CHANGELOG.md` updated.

## Coverage Matrix

| Requirement (Goal / blueprint / ROADMAP-v3 M1 DoD) | Task | Status |
|---|---|---|
| Running-header/footer removal algorithm | T1.1 | Mapped |
| Multi-column reading-order algorithm | T1.1 | Mapped |
| Pure + deterministic + no pdfjs import in domain | T1.1 | Mapped |
| Injectable `extractTextItems` seam wired into loader | T2.1 | Mapped |
| Fail-soft fallback to `extractText` | T2.1 | Mapped |
| Backward-compatible default output shape | T2.1 | Mapped |
| Real-PDF integration proof | T2.1 | Mapped |
| Non-negative recall@k delta via M0 harness | T2.1 | Mapped |
| Zero new dependency | D1 + Dependencies | Mapped |
| `pnpm --filter @usetheo/rag test` green (Goal metric) | Phase 3 | Mapped |

**Coverage: 10/10 (100%).**

## Global Definition of Done

- [ ] All tasks' DoD satisfied.
- [ ] `pnpm --filter @usetheo/rag test` green (mock-free algorithm tests + loader seam/fallback tests).
- [ ] `test:integration` green (real-PDF cleanup) where gated; cleanly SKIPPED otherwise.
- [ ] M0 recall@k delta ≥ 0 recorded on the labeled corpus (a drop blocks the ship).
- [ ] `typecheck` + `lint` clean; no pdfjs import in `pdf-layout.ts`.
- [ ] Zero new dependencies.
- [ ] `CHANGELOG.md` `[Unreleased] § Added` updated.
- [ ] Each changed file ≤ 500 LoC (`pdf-layout.ts` < 200).

## Failure scenarios (when I/O external)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `unpdf.extractTextItems` (pdfjs under the hood) | throws / returns a malformed/empty shape on a PDF it can't position | unit test injects an `extractTextItems` stub that throws | loader falls back to `extractText` (current path) — text still produced, no regression; observable warn (D3, R3) |

## Final Phase: Integration Validation (MANDATORY)

### Execution
1. `pnpm --filter @usetheo/rag test` — unit tier (algorithms + loader seam/fallback, mock-free).
2. `pnpm --filter @usetheo/rag typecheck` + `lint` (assert no pdfjs import in `pdf-layout.ts`).
3. `pnpm --filter @usetheo/rag test:integration` — real-PDF cleanup (where the gate is met).
4. M0 proof: `eval:live` over the labeled PDF corpus → record the recall@k delta (cleaned vs. current); assert ≥ 0.
5. Failure-scenarios pass: injected `extractTextItems` throw → assert fallback to `extractText`.

### Acceptance Criteria
- [ ] `pnpm --filter @usetheo/rag test` exits 0 and `pnpm --filter @usetheo/rag test:integration` exits 0 (integration SKIPPED cleanly where gated).
- [ ] The `eval:live` run records a recall@k delta ≥ 0 in `knowledge-base/reviews/pdf-noise-columns-implement-validate-*.md` (a negative delta returns to the algorithm, not a ship).
- [ ] The fallback failure-scenario test (`test_loader_falls_back_to_extractText_on_items_failure`) exits 0 — a throwing `extractTextItems` still yields text.
- [ ] `git diff --stat main..HEAD -- packages/core/package.json` shows no dependency line added; `grep -cE "import.*pdfjs" packages/core/src/domain/loaders/pdf-layout.ts` returns 0.

### If Validation Fails
Return to the failing task's TDD; do NOT edit the plan mid-implementation (`rules/cycle-implement.md`).
