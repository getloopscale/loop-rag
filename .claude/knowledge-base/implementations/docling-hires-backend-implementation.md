# Implementation summary — docling-hires-backend (M4)

**Date:** 2026-07-10 · **Branch:** develop · **Plan:** SHIPPABLE_WITH_CAVEATS 86.8 (+ owner pivot addendum) · **Milestone:** ROADMAP-v3 M4

## What shipped — a TWO-TIER PDF hi_res backend (owner-driven parsimony pivot)

Closes the PDF table-structure gap with a **zero-dependency default** + an **opt-in ML escalation** — no
mandatory heavy dependency.

| Tier | Task | What | Coupling |
|---|---|---|---|
| **Tier-1 (DEFAULT)** | T4.1 | pure-TS **geometry table reconstruction** — detects aligned grids from the M1 coordinates → `content_type='table'` chunks (markdown + grid) | **ZERO dependency** (reuses M1 `PdfTextItem`) |
| **Tier-2 (opt-in)** | T1.1–T3.1 | **docling** backend — `mapDoclingToChunks` + async docling-serve client behind an injectable `convert` seam; opt-in via `LOOPKNOWLEDGE_DOCLING_URL`; fail-soft to the default | **WEAK** — zero npm dep (stdlib fetch), domain never imports docling, operational-service-only |

**hi_res PDF routing:** docling when `LOOPKNOWLEDGE_DOCLING_URL` is set (tier-2, best quality) → else the geometry
tier-1 (zero-dep default). Fast tier + non-PDF + non-adopters (no config) are byte-for-byte unchanged.

## Evidence it is 100% functional

- **Unit tier (mock-free):** `pnpm --filter looprag test` → 95 files, **700 passed**, 0 type errors.
  New: 6 `pdf-tables` cases (aligned grid detected; prose / 2-row block NOT a table; table isolated from
  prose; empty), 7 `docling-map` cases, 4 `docling-loader` cases (incl. the async submit→poll→result
  lifecycle via injected fetch + typed-error), 3 loader cases (hi_res emits a table; fast tier does not).
- **API tier:** 3 `fileToChunks` docling-wiring cases — docling used when configured, **fail-soft degrade**
  to the default on failure (degrade warning observed), unchanged when unconfigured.
- **Integration tier (REAL pgvector/PDF):** the hi_res real-PDF test on uber_2021 10-K → text stays
  coherent (`"Uber"` present, no scramble) + reconstructed table chunks reported; the docling smoke SKIPs
  cleanly without `LOOPKNOWLEDGE_DOCLING_URL`.
- **Lint + typecheck:** clean. **Zero new dependencies** (tier-1 pure geometry; tier-2 stdlib fetch). No
  docling import in the domain (`grep` = 0).

## Honesty (Rule 3)

- **Tier-1's ceiling is stated, not hidden:** the geometry heuristic reconstructs **well-formed / left-aligned
  tables**; **borderless / merged-cell financial tables are its ceiling** — those escalate to the opt-in
  docling tier-2. The real-PDF test asserts the path stays sound (coherent text) + reports the table count,
  NOT a hard table floor (which would be false on borderless PDFs).
- **No mandatory dependency:** the owner's concern (avoid a strong/indirect dependency) is fully honored —
  the default hi_res backend is zero-dep pure-TS; docling is a documented, opt-in, fail-soft escalation.
- **docling-serve service** is NOT running in the dev container → its real-service smoke SKIPs in-session
  (the operator runs it once deployed); the CODE + fixture tests are fully green.

## Next

`/review docling-hires-backend` → `/release`. No blocker outstanding.
