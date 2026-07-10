---
slug: pdf-noise-columns
version: 1.0
owner: paulohenriquevn
created_at: 2026-07-10
milestone_id: M1
---

# Discovery Plan — cheap PDF quality wins (header/footer noise + multi-column reading order)

## Context

ROADMAP-v3 M1 (`ROADMAP-v3.md`): close the two most common "PDF hell" gaps (Unstract #4 running-header
noise; #2 multi-column reading order) in the digital-PDF path — pure-TS, zero new service, zero new dep.
Baseline verified 2026-07-10: `packages/core/src/domain/loaders/unpdf-loader.ts` uses `unpdf.extractText`
which returns **text per page only, NO coordinates** — so it cannot detect repeated headers/footers or
reorder columns. unpdf DOES expose `getDocumentProxy` (→ pdfjs `page.getTextContent()` whose items carry
a `transform` = position), so the coordinate data needed is reachable within the EXISTING dependency
(Rule 9 — no new dep). This discovery confirms the coordinate API + the two established algorithms
(running-header detection by cross-page repetition; multi-column ordering by x-clustering) before we plan.

## Objective

Produce a blueprint that answers HOW to (a) obtain per-text-item coordinates from unpdf, (b) detect +
strip repeated running headers/footers, and (c) linearize multi-column pages into human reading order —
all pure-TS over the existing unpdf dep, with a deterministic test strategy. Success = the coordinate API
verified in our tree, both algorithms specified precisely enough to implement, an explicit build-vs-buy
verdict (implement in-house vs a layout lib), and a test-fixture plan.

## In scope

- `unpdf` coordinate API (`getDocumentProxy` / `getResolvedPDFJS` / `getTextContent`) — our node_modules.
- pdfjs `TextItem` shape (`str`, `transform`, `width`, `height`) — the coordinate source.
- The two algorithms: running-header/footer detection (cross-page y-band repetition) + multi-column
  reading order (x-gap clustering → column order).
- `packages/core/src/domain/loaders/unpdf-loader.ts` (the integration target) + M0 eval harness (proof).

## Out of scope

- Scanned/OCR PDFs (M4 docling — demand-gated), PDF table structure (M4), formulas/charts.
- Any new npm dependency (Rule 9 — coordinates come from the existing unpdf/pdfjs).
- Changing the fast-tier text-only path semantics beyond the reading-order/noise cleanup.

## ADRs (how to investigate)

### D1 — Confirm the coordinate API in OUR tree, not from docs
Verify `getDocumentProxy`/`getTextContent` exist + their TextItem shape by reading the unpdf `.d.ts` in
`node_modules` — feasibility must be grounded in the version we actually ship (unpdf 1.6.2), not blog docs.

### D2 — Algorithms are established, not reference-derived
The references (llama-index/r2r) do NOT ship header/footer or column-ordering readers (verified: grep
empty). So the technique corner cites the established algorithms (document-layout literature) + the
Unstract source, honestly — this is algorithmic prior art, not a reference-project pattern. No fabricated
`references/` citation.

### D3 — Pure-TS, deterministic, test-first
The cleanup must be pure functions over `TextItem[]` (position in, cleaned text out) so they unit-test
deterministically without a live PDF, and prove a non-negative recall delta via the M0 harness on a
labeled corpus.

## Research questions

| Qid | Question | Corner | Method |
|---|---|---|---|
| Q1 | How do we obtain per-item coordinates from unpdf 1.6.2 in our tree? (`getDocumentProxy`→pdfjs `getTextContent`; the `TextItem` `transform`/`width` shape) | tools | Read unpdf `.d.ts` + pdfjs TextItem type in node_modules |
| Q2 | What is the running-header/footer detection algorithm? (cross-page repetition of text at the same top/bottom y-band; threshold on page fraction) | techniques | Specify from document-layout literature + the Unstract source |
| Q3 | What is the multi-column reading-order algorithm? (x-gap clustering into columns; order top→bottom within column, columns left→right) | techniques | Specify the x-clustering + ordering algorithm |
| Q4 | How do we test this deterministically + prove the gain? (pure `TextItem[]`→text fns unit-tested; M0 harness recall delta on a labeled multi-column/header-noisy corpus; r2r example PDFs as real fixtures) | tests | Read M0 eval harness + the seam-injection precedent + r2r example PDFs |
| Q5 | What dependency footprint? (zero new — coordinates from existing unpdf; the loader seam already injects `extractImages`/`recognize`) | deps | Read unpdf-loader.ts injection seam + package.json |

## Coverage Matrix

| Corner | Questions | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q5 | Covered |
| Tools | Q1 | Covered |
| Techniques | Q2, Q3 | Covered |

Coverage: 4/4 corners (100%); 5 questions (within budget).

## Halt-loop checkpoints

- Q1 must end with the exact unpdf function + the pdfjs `TextItem` field carrying position (`transform`).
- Q2/Q3 must produce algorithms precise enough to implement (thresholds + ordering rules stated).
- Every citation is a real path in our tree (repo or node_modules) or the Unstract/gap-analysis source —
  no fabricated `knowledge-base/references/` path (D2 — the technique is algorithmic, honestly noted).

## Acceptance Criteria

- Q1–Q5 answered with a real citation.
- The coordinate API verified in unpdf 1.6.2 (`node_modules` `.d.ts`).
- Both algorithms specified (thresholds + ordering).
- A deterministic test strategy + the M0-harness proof plan.
- Blueprint has all 4 coverage corners + ≥ 1 ADR + a build-vs-buy verdict.

## Global Definition of Done

Blueprint scores ≥ SHIPPABLE_WITH_CAVEATS at `/discover-confidence`, zero fabricated citations, all four
coverage corners non-empty.
