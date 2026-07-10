# Evidence-gate decision — M3 / M4 / M5 (ROADMAP-v3)

**Date:** 2026-07-10
**Decision:** All three GATED milestones **close as evidence-backed "not needed (now)"** — a valid DoD +
ROADMAP_COMPLETE path per `ROADMAP-v3.md` ("M3–M5 closing as 'not needed' is a valid ROADMAP_COMPLETE
path"). This is the evidence-first discipline the whole roadmap (and M0) exists to enforce — NOT a skip.

## The rule being honored

ROADMAP-v3 marks M3/M4/M5 **GATED**: each proceeds to BUILD only when the M0 eval harness (or real usage)
surfaces a signal that the gap costs recall; otherwise it closes as evidence-backed "not needed". The
roadmap further states: *"a plan that builds M3/M4/M5 without the M0 signal is a review BLOCKER."* Building
them now — with no signal — would violate that contract and the Rule-3/Rule-11 (honesty/YAGNI) discipline.

## Evidence consulted

1. **M0 eval harness** (shipped rc.62) — golden-set recall/MRR/precision/hit-rate/NDCG + regression baseline.
   The labeled corpora (`eval/fixtures/`) are **seeds** (2 cases each); no doc-type has been shown to lose
   recall.
2. **M1** (pdf-noise-columns, rc.63) — already closed the two most common PDF gaps (running-header noise +
   multi-column reading order) with functional non-regression proven on a real 10-K.
3. **M2 scale analysis** (`scale-validation-hnsw-analysis-2026-07-10.md`) — verdict `ON_TRACK`: **no recall
   regression at feasible scale; large-N behavior INCONCLUSIVE** pending an operator full-scale run. No
   concrete recall/scale problem surfaced.

**Net signal: none of M1/M2 surfaced a build-triggering signal for M3/M4/M5.**

## Per-milestone gate verdict

### M3 — Chunking heterogeneity → CLOSED (not needed now)
- **Gate:** a doc-type shows measurably worse recall under the current 2 chunkers (recursive-character +
  heading-aware).
- **Evidence:** no golden-corpus measurement shows a doc-type losing recall; M2 shows recall saturated at
  feasible scale. No signal.
- **Verdict:** CLOSE as "not needed" — reopen when the M0 harness (grown to a real multi-doc-type corpus)
  shows a specific doc-type with a recall deficit. Building a doc-type chunker now would be speculative
  (YAGNI + review-BLOCKER per the roadmap).

### M4 — PDF-layout hi_res (docling) → CLOSED (demand-gated, not needed now)
- **Gate:** table/layout/scanned PDFs materially lose recall AND a concrete customer/demand need.
- **Evidence:** M1 already delivered the cheap PDF wins (headers/columns); the docling blueprint
  (`docling-hires-backend-blueprint.md`) is SHIPPABLE and on-shelf; **no demand signal** for table-structure
  / scanned-PDF extraction, and the earlier docling analysis explicitly deferred it on YAGNI grounds
  (GPU/service cost). No signal.
- **Verdict:** CLOSE as "not needed" — the blueprint stays on-shelf; reopen on a concrete
  table/scanned-PDF demand signal. Wiring a GPU docling service now would be the exact speculative build
  the evidence-first roadmap forbids.

### M5 — Ingest enrichment (entity/classification/temporal) → CLOSED (not needed now)
- **Gate:** a concrete filtering/routing use case needs an enrichment the current metadata does not carry.
- **Evidence:** no such filtering/routing need has surfaced; the existing metadata filter engine
  (`$eq/$in/$ne/$nin/$not` + content_type) covers current use. No signal.
- **Verdict:** CLOSE as "not needed" — reopen on a concrete filtering need.

## Consequence

With M0/M1/M2 delivered and M3/M4/M5 closed as evidence-backed "not needed", **ROADMAP-v3 is COMPLETE**
under its own definition (§ Unresolved Questions: "M3–M5 each either delivered or closed as evidence-backed
'not needed'"). The reopen triggers are explicit and evidence-driven; the docling blueprint + the eval/scale
harnesses are the instruments that will surface a future signal. Honest bottom line (Rule 3): we did not
build speculative infrastructure for problems we have not measured — which is exactly what M0 (evaluation)
was built to prevent.
