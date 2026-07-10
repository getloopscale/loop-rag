---
slug: docling-hires-backend
version: 1.0
owner: paulohenriquevn
created_at: 2026-07-10
---

# Discovery Plan — docling as an optional `hi_res` extraction backend (spike)

## Context

looprag deferred PDF table extraction (M3 ADR D5) and has no layout/formula/VLM understanding
(`docling-analysis-2026-07-10.md`). docling (IBM, MIT) solves exactly these via a layout model +
TableFormer + OCR ensemble, and ships **docling-serve** (a REST service). M4 built the tier seam
(`ingest_mode=hi_res` + the `MIME_TO_LOADER`/`fileToChunks` loader boundary + the worker replay
path), which is the natural plug point for a docling-class extractor. This spike investigates
whether we can wire docling-serve as an OPTIONAL `hi_res` backend and, critically, the three open
unknowns from the preparedness note: (1) the DoclingDocument → LoadedChunk mapping, (2) the service
architecture (async lifecycle + in-cluster tenancy), (3) the cost model.

Baseline (verified 2026-07-10):
- Loader seam: `packages/api/src/server/ingest/file-to-text.ts` (`MIME_TO_LOADER`, `fileToChunks`, `isHiResMime`).
- Chunk shape: `packages/core/src/domain/loaders/types.ts` (`LoadedChunk` = `{ text, meta:{ contentType?, table?:{rows,columns}, ... } }`).
- Worker replay path: `packages/api/src/worker-stage-executor.ts` (`loaded_chunks` present ⇒ replay).
- Tier: `packages/api/src/server/handlers/documents.ts` (`resolveIngestMode`, M4).

## Objective

Produce a blueprint that answers HOW to integrate docling-serve as an opt-in `hi_res` backend
with (a) a concrete DoclingDocument→LoadedChunk mapping (tables/texts/pictures), (b) a service
architecture (async submit/poll/result + in-cluster Model-B tenancy + fail-fast typed errors),
(c) a cost/ops model (image size, GPU vs CPU latency, the multi-worker task-registry constraint).
Success = every question answered with a real citation (web docs + our code + the competitive
note); a mapping table precise enough to implement; an explicit build-vs-buy verdict.

## In scope

- docling-serve REST API (endpoints, options, async lifecycle, deployment) — official docs.
- `docling_core.types.doc` DoclingDocument model (TableData/TableCell/DocItemLabel) — the mapping source.
- looprag's loader seam + chunk shape + M4 tier (the integration target).
- `knowledge-base/competitive/docling-analysis-2026-07-10.md` (the preparedness baseline).

## Out of scope

- Reimplementing TableFormer/layout in TypeScript (Rule 9 — the whole point is to CONSUME docling).
- A local (non-service) docling embed in Node — docling is Python; a service call is the boundary.
- Local ASR / audio (orthogonal; M1/M2 already own audio/video via Whisper).
- Changing the `fast`/default path (stays the zero-ML deterministic office/pdf-text extractor).

## ADRs (how to investigate)

### D1 — Service boundary, not a library
docling is Python + ML models; looprag is TS/Node. Investigate the REST integration (docling-serve
over HTTP from the worker), NOT an in-process embed. Zero new npm dep (stdlib `fetch`); the "dep"
is an in-cluster SERVICE.

### D2 — Async is mandatory
The sync `/v1/convert/source` has a ~2-min server timeout; real PDFs take seconds/page. The blueprint
MUST target the async endpoints (`/v1/convert/file/async` + poll/result) and reconcile with our
existing pg-boss worker.

### D3 — Mapping fidelity is the core risk
DoclingDocument tables (TableData: `num_rows`/`num_cols`/`table_cells` with `row_span`/`col_span`/
header flags) are RICHER than our flat `meta.table:{rows,columns}`. The blueprint MUST decide: flatten
(export_to_markdown + a rectangular grid) vs. enrich our meta shape. Same for texts (DocItemLabel →
content_type) and pictures.

## Research questions

Corner mapping (each Q → exactly one of tests/deps/tools/techniques):

| Qid | Focus | Corner | Method |
|---|---|---|---|
| Q1 | Deterministic test without a live service | tests | Read our M3/M4 seam-injection pattern + a fixture DoclingDocument JSON |
| Q2 | Zero-npm-dep HTTP integration + the ops dependency | deps | Read docling-serve deploy docs + our fileToChunks seam |
| Q3 | docling-serve async API + deployment + costs | tools | Read docling-serve REST/async docs + technical report |
| Q4 | DoclingDocument → LoadedChunk mapping + tenancy | techniques | Read docling-core TableData/DocItemLabel + our LoadedChunk shape |

### Coverage Corner 1 — Integration Tests

**Q1 (tests):** How do we test a `createDoclingLoader()` deterministically without a running
docling-serve? What fixture shape (a canned DoclingDocument JSON) proves the mapping produces the
right typed `LoadedChunk[]`?
- Method: Read the M2/M3 seam-injection precedent (`office-loader.test.ts` fixture AST, the
  injected `parse`/`recognize` seams) + a sample DoclingDocument JSON.

### Coverage Corner 2 — Dependencies

**Q2 (deps):** Can the integration ship with ZERO new npm dependency (call docling-serve via stdlib
`fetch`), and what is the true dependency — an in-cluster docling-serve SERVICE (Docker image,
CPU/GPU)?
- Method: Read docling-serve deployment docs (image variants, sizes) + our `file-to-text.ts` seam.

### Coverage Corner 3 — Tools

**Q3 (tools):** What is the docling-serve async request/response contract (submit → poll → result),
the conversion options we set (`do_table_structure`, `table_structure` mode, `to_formats`,
`image_export_mode`, `ocr_engine`), the deployment shape, and the cost model (image size, GPU vs
CPU latency, the multi-worker task-registry caveat)?
- Method: Read docling-serve REST/async docs, deployment.md, and the Docling Technical Report perf
  section.

### Coverage Corner 4 — Techniques

**Q4 (techniques):** How does a DoclingDocument map onto our `LoadedChunk`? Specifically: `tables`
(TableData grid/cells + row/col spans + header flags → our `content_type='table'` + `meta.table`),
`texts` (DocItemLabel: TEXT/SECTION_HEADER/FORMULA/CODE → chunk text + content_type), `pictures`
(→ `content_type='image'`, reusing OCR or the docling picture text). AND the tenancy/security
architecture (docling-serve MUST run in-cluster per Model-B; customer docs never leave our infra).
- Method: Read `docling_core.types.doc` TableData/TableCell/DocItemLabel + our `LoadedChunk` +
  `loopscale-data/CLAUDE.md` tenancy invariants.

## Coverage Matrix

| Question | Corner | Method | Reference/source (verified) |
|---|---|---|---|
| Q1 | Integration tests | Read seam pattern + fixture | repo `packages/core/src/domain/loaders/office-loader.test.ts` |
| Q2 | Dependencies | Read deploy + seam | web docling-serve deployment.md + repo `packages/api/src/server/ingest/file-to-text.ts` |
| Q3 | Tools | Read async API + perf | web docling-serve REST/async docs + Docling Technical Report (arXiv:2408.09869) |
| Q4 | Techniques | Read model + chunk + tenancy | web docling-core `document.py` + repo `packages/core/src/domain/loaders/types.ts` + `loopscale-data/CLAUDE.md` |

All 4 corners have ≥ 1 question; 4 questions total (within budget); ≤ 3 per corner.

## Halt-loop checkpoints (for /discover-execute)

- Q3 must end with the concrete async lifecycle (submit → task_id → poll/ws → result) + the
  documented multi-worker task-registry constraint.
- Q4 must produce the field-level DoclingDocument→LoadedChunk mapping table + the explicit
  flatten-vs-enrich decision for tables.
- Every citation is a real repo path, a real web doc URL, or the competitive note — no fabricated
  `knowledge-base/references/` path.

## Acceptance Criteria

- Q1–Q4 answered with a real citation.
- A field-level mapping table (DoclingDocument → LoadedChunk).
- The async service architecture + in-cluster tenancy stance stated explicitly.
- A cost/ops model (image size, GPU/CPU latency, the multi-worker caveat) + a build-vs-buy verdict.
- Blueprint has all 4 coverage corners populated + ≥ 1 ADR.

## Global Definition of Done

Blueprint scores ≥ SHIPPABLE_WITH_CAVEATS at `/discover-confidence`, zero fabricated citations, all
four coverage corners non-empty.
