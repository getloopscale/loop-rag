---
slug: docling-hires-backend
version: 1.0
owner: paulohenriquevn
created_at: 2026-07-10
source_plan: knowledge-base/discoveries/plans/docling-hires-backend-plan.md
---

# Blueprint: docling as an optional `hi_res` extraction backend

## Context

looprag deferred PDF table extraction (M3 ADR D5) and has no layout/formula/VLM understanding
(`knowledge-base/competitive/docling-analysis-2026-07-10.md`). docling (IBM, MIT) solves exactly
these — layout model + TableFormer + OCR ensemble — and ships **docling-serve**, a REST service.
M4 built the tier seam (`ingest_mode=hi_res` + the `MIME_TO_LOADER`/`fileToChunks` loader boundary
+ the worker's `loaded_chunks` replay path). This blueprint distills how to wire docling-serve as an
OPT-IN `hi_res` backend, resolving the three unknowns: the DoclingDocument→LoadedChunk mapping, the
async service architecture (+ in-cluster tenancy), and the cost/ops model.

## Objective

Give an implementable design: a field-level DoclingDocument→LoadedChunk mapping, an async
service architecture (submit→poll→result + Model-B tenancy + typed errors), a cost model, and a
build-vs-buy verdict — reusing the M4 tier + loader seam, zero new npm dep.

## Coverage Corner 1 — Integration Tests

**Deterministic tests without a live docling-serve.** Our M2/M3 loaders already prove the pattern:
`packages/core/src/domain/loaders/office-loader.test.ts` injects a fixture AST via the `parse` seam
and a stub `recognize` — no real officeparser/tesseract runs. Mirror it: `createDoclingLoader({
convert })` takes an injectable `convert(buf, mime) → Promise<DoclingDocument>` seam; unit tests feed
a **canned DoclingDocument JSON fixture** (a doc with one `texts` paragraph, one `tables` TableData
2×2 with a header row + a merged cell, one `pictures` item) and assert the produced `LoadedChunk[]`:
one text chunk (no contentType), one `content_type='table'` chunk (markdown + `meta.table`), one
`content_type='image'` chunk. The default `convert` calls docling-serve over HTTP; the seam keeps
the mapping logic 100% deterministic (the exact `text_only`/fixture discipline from M3/M4). A real
docling-serve smoke is a gated integration test (like the M3 `it.skipIf(!ffmpegOnPath)` real-ffmpeg
test), not a CI default.

## Coverage Corner 2 — Dependencies

**Zero new npm dependency; the "dependency" is an in-cluster SERVICE.** The worker calls
docling-serve with Node stdlib `fetch` (parsimony ladder rung 2/3 — no axios/sdk). The office
loader is registered in `packages/api/src/server/ingest/file-to-text.ts` (`MIME_TO_LOADER`); a
`createDoclingLoader()` slots in as the `hi_res` variant for `application/pdf` (and optionally
office) behind the M4 `ingest_mode==='hi_res'` gate. The real cost is an **operational** dependency:
a docling-serve container (`quay.io/docling-project/docling-serve`) running in OUR cluster —
CPU-only or GPU (CUDA) image, 4.4–11.4 GB (ML weights); a `docling-serve-slim` variant is coming to
shrink it. This mirrors how M2's `ffmpeg` is an optional system binary, not an npm dep — the
default/`fast` path never needs it.

## Coverage Corner 3 — Tools

**docling-serve async lifecycle (mandatory — the sync endpoint has a ~2-min server timeout):**

1. **Submit** `POST /v1/convert/file/async` (multipart: `files=@doc.pdf` + option form fields) OR
   `POST /v1/convert/source/async` (JSON `http_sources`/S3) → returns `{ task_id }` immediately.
2. **Poll** `GET /v1/status/poll/{task_id}?wait=N` (server blocks up to N s) until
   `task_status ∈ {success, failure}` — OR subscribe `WS /v1/status/ws/{task_id}` for push updates.
3. **Fetch** `GET /v1/result/{task_id}` → the DoclingDocument JSON (+ markdown). **Result is
   cleaned up after retrieval** (single-use InBody/Zip targets) — fetch exactly once, persist.

**Conversion options we set** (in the `options` body / form fields): `to_formats=["json","md"]`
(we need the structured JSON for tables + the markdown for text), `do_table_structure=true`,
`table_structure` mode = `fast` (default) or `accurate`, `do_ocr=true`, `ocr_engine` (EasyOCR
default; Tesseract/RapidOCR selectable), `image_export_mode=placeholder|referenced` (keep the doc
small; we OCR/caption separately), optional `do_formula_enrichment`/`do_picture_classification`.

**Cost/ops model** (Docling Technical Report, arXiv:2408.09869): ~**481 ms/page on an L4 GPU**,
~**3.1 s/page on x86 CPU**, ~1.26 s/page on M3 Max; **OCR dominates** (~13 s/page CPU with EasyOCR),
TableFormer ~1.74 s/table CPU. Disabling OCR + table structure saves ~75% runtime. **Deployment
constraint (load-bearing):** docling-serve's async task registry is IN-MEMORY per replica — multi-
worker / multi-replica needs **sticky sessions or a single worker** (issues #226/#378/#467) or the
poll returns "Task not found". So v1 runs **one docling-serve replica** (scale vertically / add
replicas only with sticky routing), and OUR worker owns the retry/queue (pg-boss), not docling's RQ.

## Coverage Corner 4 — Techniques

**The DoclingDocument → LoadedChunk mapping (the core deliverable).** DoclingDocument top-level:
`texts: TextItem[]`, `tables: TableItem[]`, `pictures: PictureItem[]`, `body/furniture/groups`
(NodeItem trees for reading order). Mapping to our `LoadedChunk` (`packages/core/src/domain/loaders/
types.ts`):

| DoclingDocument element | → LoadedChunk | Mapping rule |
|---|---|---|
| `TextItem` label ∈ {TEXT, SECTION_HEADER, LIST_ITEM, TITLE, CAPTION} | text chunk (no `contentType`) | `text = item.text`; walk `body` for reading order (docling's layout model already fixed multi-column order) |
| `TextItem` label = FORMULA | text chunk, `meta.docItemLabel='formula'` | preserve LaTeX/text; NEW small optional meta field (forward-compat, no schema break) |
| `TextItem` label = CODE | text chunk, `meta.docItemLabel='code'` | preserve verbatim |
| `TextItem` label ∈ {PAGE_HEADER, PAGE_FOOTER} | dropped (furniture) | headers/footers are noise for RAG |
| `TableItem` (`TableData`: `num_rows`, `num_cols`, `table_cells[]`) | `content_type='table'` chunk | `text = TableItem.export_to_markdown()`; `meta.table.rows` = grid via `export_to_dataframe()`/the `grid`; `meta.table.columns` = cells with `column_header=true` |
| `TableCell` `row_span`/`col_span`/`start_*_offset_idx` | (fidelity decision, D-below) | v1 FLATTEN to a rectangular grid (repeat spanned cell text across covered cells) → our `meta.table` shape; keep docling's markdown (which encodes spans) in `text` |
| `PictureItem` (bbox, classification, image ref, caption) | `content_type='image'` chunk | `text` = docling's picture caption/OCR text if present; else route the referenced image through our existing M0 OCR loader |
| `key_value_items` | metadata (optional) | out of scope for v1 |

**Fidelity decision (D3 resolved):** v1 stores the docling **markdown** in `chunk.text` (which
faithfully encodes spans/headers) and a **flattened rectangular `meta.table.rows`** (same shape M3
already persists + the retriever already validates as a JSON string). This preserves human/embedding
fidelity in `text` while keeping our stored `meta.table` contract unchanged — no migration. A richer
`meta.table` (per-cell spans) is a documented followup, NOT v1.

**Tenancy/security architecture (Model-B invariant).** docling-serve receives raw customer
documents → per `loopscale-data/CLAUDE.md` invariants (workspace_id isolation; data plane never leaves
our infra) it MUST run **in OUR cluster**, never a third-party endpoint. The worker calls it over
the internal network; no customer bytes cross a trust boundary. The `hi_res` request is a bounded,
cancellable worker stage (reuse the #74 fail-fast state machine): docling-serve timeout / 5xx /
connection-reset → typed `LoaderError` → `422 file_parse_error` (never a 500), and the doc can fall
back to the `fast` text-only extraction rather than failing the ingest.

## Cross-cutting Comparison

- **Consume, don't compete.** Our own reference `llama-index` ships `node-parser-docling` — docling
  is designed to be consumed by RAG stacks. We do the same at the loader seam; our moat (retrieval +
  Self-RAG/CRAG + edge tenancy) is untouched and is the value docling lacks.
- **The tier already models the cost.** `hi_res` = "slower/costlier/better" is exactly docling's
  profile (~3 s/page CPU, GPU-recommended). M4 exposed the knob; docling fills it. `fast`/default
  stays our zero-ML deterministic path — no regression, no forced ML dependency.
- **Async fits our worker, not docling's RQ.** We already have pg-boss + the staged worker
  (`worker-stage-executor.ts`). We drive the async submit/poll from OUR worker and own retries;
  docling-serve runs single-replica (its RQ registry is not distributed-safe yet). This sidesteps
  the #378 design flaw entirely.
- **OOXML stays ours.** For well-formed docx/pptx/xlsx our AST path is deterministic + cheaper than
  rendering to an image for TableFormer. Route to docling primarily for **PDF** (tables/layout/
  scanned) — the gap we actually have (D5). Office → docling only if a future need appears.
- **Mapping fidelity is the only real loss.** docling's rich tables (spans/hierarchy) flatten into
  our `meta.table` grid; the markdown in `text` retains the structure for embedding/answering. This
  is an acceptable v1 tradeoff, explicitly bounded.

## ADRs

### D1 — docling-serve as an in-cluster REST service behind the `hi_res` loader seam (zero npm dep)
A `createDoclingLoader({ convert })` registered for `application/pdf` under `ingest_mode==='hi_res'`;
default `convert` calls docling-serve via stdlib `fetch`. **Alternatives rejected:** (a) reimplement
TableFormer/layout in TS — Rule 9 violation, months of work; (b) embed docling in-process — it's
Python; (c) a third-party docling SaaS — breaks Model-B data-plane tenancy.

### D2 — Async lifecycle owned by OUR pg-boss worker; docling-serve single-replica
Submit `/v1/convert/file/async` → poll `/v1/status/poll/{id}?wait=N` → `GET /v1/result/{id}` (fetch
once). Our worker owns retry/timeout (reuse #74 state machine). docling-serve runs one replica (its
async task registry is in-memory, not distributed-safe — #378). **Alternatives rejected:** (a) sync
`/v1/convert/source` — 2-min server timeout kills real PDFs; (b) rely on docling's RQ across replicas
— the documented multi-worker "Task not found" flaw.

### D3 — v1 mapping: markdown-in-`text` + flattened rectangular `meta.table` (no schema migration)
Store docling's `export_to_markdown()` in `chunk.text` (encodes spans) + a flattened `meta.table.rows`
(the existing M3 shape). **Alternatives rejected:** (a) a rich per-cell `meta.table` with spans —
schema migration + retriever change, YAGNI for v1 (followup); (b) markdown only — loses the machine-
readable grid the M3 contract already carries.

### D4 — Route PDF to docling; keep OOXML on our deterministic AST path
`hi_res` PDF → docling (tables/layout/scanned — the D5 gap); office `fast`+`hi_res` stay on
officeparser AST. **Alternative rejected:** send everything to docling — wasteful for well-formed
OOXML where our AST is cheaper + more reliable, and it needlessly couples all office ingest to the
service.

### D5 — Fail-safe: docling failure degrades to `fast`, never a 500
docling-serve timeout/5xx → typed `LoaderError` → the doc ingests via the `fast` text path (or a
typed `422`), never a crashed worker. **Alternative rejected:** hard-fail the ingest — one flaky
service call should not lose a document.

## Recommendations

1. **Scope a plan (`/to-plan`) for a `createDoclingLoader()` PDF `hi_res` backend** — the async
   docling-serve client (stdlib fetch) + the D3 mapping + the fail-safe degrade. It closes the D5
   PDF-tables gap without any TS ML.
2. **Deploy docling-serve in-cluster, single replica, CPU image to start** (GPU only if latency
   demands it); wire it via config (`LOOPKNOWLEDGE_DOCLING_URL`) so it is opt-in and absent in dev.
3. **Test like M3/M4** — inject the `convert` seam with a canned DoclingDocument JSON fixture
   (deterministic); one gated real-service smoke.
4. **Keep `fast`/default + OOXML on the current path** — zero-ML, cheap, unchanged latency.
5. **File followups** — rich per-cell `meta.table` (spans), formula/code `docItemLabel` retrieval,
   picture-classification — all post-v1.
6. **Position as ROADMAP-v3 M0** ("docling hi_res PDF backend") — the same CYCLE that shipped M0–M4.

## Key evidence citations

- `knowledge-base/competitive/docling-analysis-2026-07-10.md` — the preparedness baseline + gap.
- repo `packages/core/src/domain/loaders/types.ts` — the `LoadedChunk`/`meta.table` target shape.
- repo `packages/api/src/server/ingest/file-to-text.ts` — the `MIME_TO_LOADER`/`fileToChunks` seam.
- repo `packages/api/src/worker-stage-executor.ts` — the `loaded_chunks` replay path (async worker).
- repo `packages/core/src/domain/loaders/office-loader.test.ts` — the seam-injection test pattern.
- web: Docling Technical Report (arXiv:2408.09869) — per-page/per-table cost figures.
- web: docling-serve REST/async docs — endpoints (`/v1/convert/file/async`, `/v1/status/poll`,
  `/v1/result`), options, the multi-worker task-registry constraint (#226/#378/#467).
- web: docling-core `document.py` — `TableData`/`TableCell` (`row_span`/`col_span`/`column_header`),
  `DocItemLabel` values, `export_to_markdown`/`export_to_dataframe`.
