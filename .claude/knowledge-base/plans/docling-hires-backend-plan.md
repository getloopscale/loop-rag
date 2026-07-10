---
slug: docling-hires-backend
milestone_id: M4
created_at: 2026-07-10
goal: Add a docling `hi_res` PDF backend as a WEAK-coupled optional loader — a pure DoclingDocument→LoadedChunk mapping + an async docling-serve client (stdlib fetch) behind an injectable `convert` seam, opt-in via config and fail-soft to the fast path — measured by `pnpm --filter looprag test` green with new mock-free mapping unit tests AND a gated real-service smoke that SKIPs cleanly when docling-serve is absent.
---

# Plan: docling hi_res PDF backend (M4)

> **Version 1.0** — Close the PDF table-structure / layout / scanned gap (Unstract #1/#3; the deferred PDF-tables gap) by
> consuming **docling** (IBM, MIT) as an OPTIONAL `hi_res` PDF backend — **without a strong dependency**.
> Per the blueprint `.claude/knowledge-base/discoveries/blueprints/docling-hires-backend-blueprint.md`
> (SHIPPABLE, on-shelf): a `createDoclingLoader({ convert })` behind an injectable `convert(buf,mime) →
> DoclingDocument` seam; the default `convert` calls **docling-serve** async (submit→poll→result) over
> **stdlib `fetch` (zero new npm dep)**; the domain maps `DoclingDocument → LoadedChunk` at the boundary
> (never imports docling); it is **opt-in** (config `LOOPKNOWLEDGE_DOCLING_URL`, absent in dev) and **fail-soft**
> (docling failure degrades to the `fast` text path). The `fast`/default + OOXML paths are unchanged.

## Goal

> Add a docling `hi_res` PDF backend as a WEAK-coupled optional loader — a pure DoclingDocument→LoadedChunk
> mapping + an async docling-serve client behind an injectable `convert` seam, opt-in via config and
> fail-soft to the fast path — measured by `pnpm --filter looprag test` green with new mock-free
> mapping unit tests AND a gated real-service smoke that SKIPs cleanly when docling-serve is absent.

## Context

ROADMAP-v3 M4 — REOPENED 2026-07-10 (the product owner confirmed difficult PDFs — tables/scanned — are a
real use case, so the demand-gate signal fires). The DISCOVER phase is DONE: the blueprint
(`.claude/knowledge-base/discoveries/blueprints/docling-hires-backend-blueprint.md`, SHIPPABLE) resolved
the three unknowns — the field-level DoclingDocument→LoadedChunk mapping (D3), the async service
architecture (D2), and the cost/ops model — and specified the WEAK-coupling contract (D1 + D4). This plan
implements that design. The gap analysis
(`.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md`) named PDF-layout our
remaining PDF gap after M1 closed headers/columns.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/loaders/docling-types.ts` (NEW) | 0 | — | (NEW) our own minimal `DoclingDocument`/`DoclingTable`/`DoclingTextItem`/`DoclingPicture` structural types | domain owns the shape (no docling import — DIP) |
| `packages/core/src/domain/loaders/docling-map.ts` (NEW) | 0 | — | (NEW) pure `mapDoclingToChunks(doc): LoadedChunk[]` (D3 mapping) | pure, deterministic, no I/O; drops PAGE_HEADER/FOOTER; markdown-in-text + flattened meta.table |
| `packages/core/src/domain/loaders/docling-map.test.ts` (NEW) | 0 | — | (NEW) mock-free RED tests over a canned DoclingDocument fixture | synthetic fixture; no service |
| `packages/core/src/domain/loaders/docling-loader.ts` (NEW) | 0 | — | (NEW) `createDoclingLoader({ convert })` (Loader) + `createDoclingConvert(url)` async client (stdlib fetch) | injectable convert seam; typed LoaderError; fail-soft |
| `packages/core/src/domain/loaders/docling-loader.test.ts` (NEW) | 0 | — | (NEW) unit tests: injected convert (fixture) → chunks; convert throws → typed error | deterministic; no live service |
| `packages/api/src/server/ingest/file-to-text.ts` | ~200 | (M4-v2) | `MIME_TO_LOADER` + `fileToChunks` + `isHiResMime` seam (`:43,169`) | hi_res PDF routes to docling ONLY when configured; else current path (no regression) |
| `packages/core/tests/integration/loaders/docling-smoke.integration.test.ts` (NEW) | 0 | — | (NEW) gated real docling-serve smoke | `skipIf(!LOOPKNOWLEDGE_DOCLING_URL)` — SKIPs when absent |
| `CHANGELOG.md` | (current) | (current) | public contract | `[Unreleased] § Added` entry |

### Current callers / dependents

- **Symbol:** `MIME_TO_LOADER` + `fileToChunks` + `isHiResMime` (`packages/api/src/server/ingest/file-to-text.ts:43,169`) — the M4-v2 hi_res seam; docling slots in for `application/pdf` under `ingest_mode==='hi_res'` when `LOOPKNOWLEDGE_DOCLING_URL` is set.
- **Symbol:** `LoadedChunk` + `LoadedChunkMeta.table` (`packages/core/src/domain/loaders/types.ts:43,47`) — the mapping target (`{ rows: string[][]; columns?: string[] }`) — unchanged (D3: markdown-in-text + flattened grid, no schema migration).
- **Symbol:** `Loader` + `LoaderError` (`packages/core/src/domain/loaders/types.ts:63,73`) — `createDoclingLoader` implements `Loader`; failures are typed `LoaderError` (→ existing `422 file_parse_error`).
- **Symbol:** the M0 OCR loader (`createOcrLoader`) — reused for `PictureItem` when docling gives no caption/OCR (blueprint D3 mapping).
- **External:** none new. docling-serve is an in-cluster SERVICE (operational dep), not an npm/code dep; the customer-bytes stay in-cluster (Model-B, blueprint § tenancy).

### Domain glossary

- **DoclingDocument** — docling's lossless output: `texts[]` (TextItem: `text`, `label`), `tables[]` (TableData: `num_rows`/`num_cols`/`table_cells[]` with `row_span`/`col_span`/`column_header`), `pictures[]`. We model only the fields we consume, in our own TS types (DIP).
- **hi_res backend** — the opt-in `ingest_mode=hi_res` PDF path; with docling configured it routes to `createDoclingLoader`, else the current M3 extraction.
- **convert seam** — the injectable `convert(buf, mime) → Promise<DoclingDocument>`; default calls docling-serve async; tests inject a fixture (deterministic, no service).
- **fail-soft degrade** — docling-serve timeout/5xx/unreachable → typed `LoaderError` → the doc ingests via the `fast` text path (never a crash / lost document) — the M1 fail-soft discipline.

### Architecture boundaries affected

- New pure modules `docling-types.ts` + `docling-map.ts` in the domain — no docling/HTTP import (DIP). The
  async HTTP client (`createDoclingConvert`) lives in `docling-loader.ts` and is injected as the default
  `convert`; unit tests inject a fixture instead (composition-root wiring at `file-to-text.ts`, per
  `rules/architecture.md § 2`). The domain never imports docling; the DoclingDocument→LoadedChunk mapping
  happens at the boundary (same pattern as M1's `PdfTextItem`).

## Prior Art & Related Work

- Blueprint `.claude/knowledge-base/discoveries/blueprints/docling-hires-backend-blueprint.md` (SHIPPABLE) — the full mapping table (D3), async lifecycle (D2), weak-coupling contract (D1, D4), cost/ops model.
- docling analysis `.claude/knowledge-base/competitive/docling-analysis-2026-07-10.md` — the preparedness gap.
- Seam-injection precedent `packages/core/src/domain/loaders/office-loader.test.ts` (fixture AST via the `parse` seam) + the M1 `PdfTextItem` boundary-mapping pattern.
- Gated real-service test precedent: the M3 `it.skipIf(!ffmpegOnPath)` real-ffmpeg smoke.

## Objective

Deliver PDF table-structure/layout/scanned understanding via docling as a weak-coupled, opt-in, fail-soft
`hi_res` backend — closing the deferred PDF-tables gap without any TS ML, zero new npm dep, no strong dependency.

## ADRs

### D1 — Weak coupling: injectable `convert` seam + stdlib fetch + domain never imports docling (Rule 9)
**Decision:** `createDoclingLoader({ convert })` with an injectable port; default `createDoclingConvert(url)`
calls docling-serve via stdlib `fetch`; the domain maps DoclingDocument→LoadedChunk at the boundary using
our own TS types.
**Rationale:** zero npm dep + zero code lock-in — if docling changes/dies we swap one function; the domain
stays pure + deterministically testable (blueprint D1; Rule 9 "encapsulate behind a domain interface").
**Alternatives rejected:** reimplement TableFormer in TS (Rule 9, months); embed docling in-process (it is
Python); a docling SaaS (breaks Model-B tenancy); import docling-core TS types into the domain (leaky).

### D2 — Async lifecycle owned by our worker; docling-serve single-replica
**Decision:** default `convert` = submit `/v1/convert/file/async` → poll `/v1/status/poll/{id}?wait=N` →
`GET /v1/result/{id}` (fetch once); our code owns retry/timeout.
**Rationale:** the sync endpoint has a ~2-min server timeout; docling-serve's async registry is in-memory
(single-replica) — blueprint D2.
**Alternatives rejected:** the sync endpoint (timeout); rely on docling's RQ across replicas (the #378 flaw).

### D3 — v1 mapping: markdown-in-`text` + flattened rectangular `meta.table` (no schema migration)
**Decision:** table chunk `text` = docling markdown (encodes spans); `meta.table.rows` = flattened grid
(the existing M3 shape); `meta.table.columns` = header cells. Drop PAGE_HEADER/PAGE_FOOTER text items.
**Rationale:** preserves fidelity in `text` while keeping the stored `meta.table` contract unchanged (no
migration) — blueprint D3.
**Alternatives rejected:** rich per-cell spans in `meta.table` (schema migration, YAGNI v1 — followup);
markdown-only (loses the machine-readable grid the M3 contract carries).

### D4 — Opt-in + fail-soft: route PDF hi_res to docling ONLY when configured; degrade to fast on failure
**Decision:** hi_res PDF → docling only when `LOOPKNOWLEDGE_DOCLING_URL` is set; else the current M3 path (no
regression). docling timeout/5xx/unreachable → typed `LoaderError` → the doc ingests via the `fast` text
path. OOXML stays on the deterministic AST.
**Rationale:** opt-in keeps dev + non-adopters unaffected; fail-soft means one flaky service call never
loses a document (D4).
**Alternatives rejected:** always-on docling (couples all PDF ingest to the service); hard-fail on docling
error (loses documents).

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| R1 | Operational dependency: docling-serve is a 4–11 GB in-cluster service (GPU-friendly). | MEDIUM | Opt-in via `LOOPKNOWLEDGE_DOCLING_URL` (absent in dev/non-adopters); single-replica CPU image to start; mirrors the ffmpeg optional-binary pattern (M2). The CODE ships + tests pass without the service (fixture); the real-service smoke SKIPs. | plan author |
| R2 | Mapping fidelity: docling's rich table spans flatten into our `meta.table` grid. | MEDIUM | Bounded v1 tradeoff (D3): markdown-in-`text` retains spans for embedding/answering; per-cell spans are a documented followup. | plan author |
| R3 | Async flakiness: docling-serve timeout / 5xx / poll "Task not found". | MEDIUM | Fail-soft degrade to fast (D4) + typed LoaderError + our-worker-owned retry/timeout; unit test asserts the degrade. | plan author |
| R4 | Customer bytes to a third party. | HIGH | docling-serve MUST run in OUR cluster (Model-B invariant, blueprint § tenancy); `convert` targets an internal URL only; never a public docling endpoint. Documented + enforced by config convention. | plan author |

## Unresolved Questions

- The exact docling-serve option set for scanned vs digital PDFs (`ocr_engine`, `table_structure` fast vs
  accurate) — start with the blueprint defaults (`do_table_structure=true`, EasyOCR, `to_formats=[json,md]`);
  tune per real corpus. Not a blocker (config).
- Whether office (docx/pptx/xlsx) should also route to docling — deferred (D4: PDF only for v1; OOXML AST is
  cheaper/reliable).

## Dependency Graph

```
Phase 1 (pure types + mapping) ─→ Phase 2 (loader + async client + fail-soft) ─→ Phase 3 (opt-in wiring) ─→ Phase 4 (integration validation)
```

## Dependencies

No new runtime or dev dependencies. Reused: stdlib `fetch` (Rung 2 — the docling-serve client, no
axios/sdk), the existing `Loader`/`LoadedChunk` contract, the M0 OCR loader (pictures). docling-serve is an
**operational** dependency (in-cluster service), NOT an npm dependency. `/deps-audit`: zero new declared deps.

## Phase 1: Pure DoclingDocument types + mapping

### T1.1 — `docling-types.ts` + `docling-map.ts` — `mapDoclingToChunks` (pure)

#### Objective
Our own minimal `DoclingDocument` TS types + a pure `mapDoclingToChunks(doc): LoadedChunk[]` implementing
the D3 mapping (texts→text, tables→content_type=table markdown+grid, pictures→content_type=image, drop
headers/footers).

#### Why this step (action + reasoning — ReAct discipline)
1. **Action** — add `docling-types.ts` (structural types, no import) + `docling-map.ts` (pure) + tests.
2. **Why necessary now** — the mapping is the core deliverable and the only fully-deterministic part;
   isolating it (D1) lets every mapping rule be unit-tested against a canned fixture WITHOUT a live service,
   before the loader/client. It precedes Phase 2 because the loader calls it.

#### Evidence
- `.claude/knowledge-base/discoveries/blueprints/docling-hires-backend-blueprint.md` § Coverage Corner 4 (the field-level mapping table + D3 fidelity decision).
- `packages/core/src/domain/loaders/types.ts:43,47` — the `LoadedChunk`/`meta.table` target shape.

#### Files to edit
- `packages/core/src/domain/loaders/docling-types.ts` (NEW).
- `packages/core/src/domain/loaders/docling-map.ts` (NEW).
- `packages/core/src/domain/loaders/docling-map.test.ts` (NEW).

#### Deep file dependency analysis
- Depends only on our `DoclingDocument` types + `LoadedChunk` (types.ts) — no docling/HTTP import (DIP). Consumed by `docling-loader.ts` (Phase 2) + its own test.

#### Deep Dives
- Invariants: pure, deterministic; PAGE_HEADER/PAGE_FOOTER text items dropped; table chunk carries markdown in `text` + a flattened rectangular `meta.table.rows` (spanned cells repeated); empty doc → `[]` (no throw).

#### Pseudo-code / Signatures
```ts
export interface DoclingTextItem { text: string; label: string; }
export interface DoclingTableCell { text: string; row_span?: number; col_span?: number; column_header?: boolean; }
export interface DoclingTableData { num_rows: number; num_cols: number; table_cells: DoclingTableCell[]; }
export interface DoclingTable { data: DoclingTableData; markdown?: string; }
export interface DoclingPicture { caption?: string; text?: string; }
export interface DoclingDocument { texts?: DoclingTextItem[]; tables?: DoclingTable[]; pictures?: DoclingPicture[]; }
export function mapDoclingToChunks(doc: DoclingDocument): LoadedChunk[];
export function tableToGrid(data: DoclingTableData): string[][]; // flattened rectangular grid (spans repeated)
```

#### TDD
RED tests in `docling-map.test.ts` (mock-free) BEFORE implementation. Representative shapes:
`RED: test_map_text_items_to_text_chunks` asserts `expect(chunks[0].text).toBe('a paragraph')` with no contentType;
`RED: test_map_table_to_content_type_table` asserts `expect(chunks[1].meta.contentType).toBe('table')` and `expect(chunks[1].meta.table.rows).toEqual([['H1','H2'],['a','b']])`;
`RED: test_drop_page_header_footer` asserts a PAGE_HEADER item is not in the output;
`RED: test_flatten_spanned_cell` asserts a col_span=2 header repeats across the covered columns.
- `test_map_text_items_to_text_chunks` — TEXT/SECTION_HEADER items → text chunks (no contentType), reading order preserved.
- `test_map_table_to_content_type_table` — a TableData 2×2 → one `content_type='table'` chunk with markdown-in-text + `meta.table.rows`/`columns`.
- `test_drop_page_header_footer` — PAGE_HEADER/PAGE_FOOTER labels dropped (noise).
- `test_map_picture_to_image_chunk` — a PictureItem with caption → `content_type='image'` chunk.
- `test_flatten_spanned_cell` — `col_span=2` cell repeats across covered columns (flattened grid, D3).
- `test_empty_doc_is_empty` — `mapDoclingToChunks({})` → `[]` (no throw).

#### Concurrency tests
(none — single-threaded) — pure functions, no async, no shared state.

#### Acceptance Criteria
- `pnpm --filter looprag test` exits 0 with the 6 new `docling-map.test.ts` cases passing.
- `grep -cE "from 'unpdf'|docling-serve|fetch\(|http" packages/core/src/domain/loaders/docling-map.ts` returns 0 (pure, no I/O/import).
- `grep -c "mapDoclingToChunks" packages/core/src/domain/loaders/docling-loader.ts` returns ≥ 1 by end of Phase 2 (caller lands there).

#### DoD
- `pnpm --filter looprag test` green; `typecheck` + `lint` clean.

## Phase 2: docling loader + async client + fail-soft

### T2.1 — `docling-loader.ts` — `createDoclingLoader({ convert })` + `createDoclingConvert(url)`

#### Objective
A `Loader` that runs the injected `convert` then `mapDoclingToChunks`; a default `convert` that drives the
docling-serve async lifecycle (submit→poll→result via stdlib fetch) with typed errors; fail-soft on failure.

#### Why this step (action + reasoning — ReAct discipline)
1. **Action** — add `docling-loader.ts` (`createDoclingLoader` + `createDoclingConvert`) + unit tests.
2. **Why necessary now** — this is the wiring triad's caller side: the loader that turns docling output into
   `LoadedChunk[]` on the ingest path. The async client is the only I/O; injecting `convert` keeps the loader
   unit-testable with a fixture (no live service). Follows Phase 1 (calls `mapDoclingToChunks`).

#### Evidence
- `.claude/knowledge-base/discoveries/blueprints/docling-hires-backend-blueprint.md` § Coverage Corner 3 (the async lifecycle: submit `/v1/convert/file/async` → poll `/v1/status/poll/{id}` → `GET /v1/result/{id}`) + § tenancy (typed errors, fail-soft).
- `packages/core/src/domain/loaders/types.ts:63,73` — `Loader` + `LoaderError`.

#### Files to edit
- `packages/core/src/domain/loaders/docling-loader.ts` (NEW).
- `packages/core/src/domain/loaders/docling-loader.test.ts` (NEW).

#### Deep file dependency analysis
- Imports `mapDoclingToChunks` (Phase 1) + `Loader`/`LoaderError` (types). The default `convert` uses stdlib `fetch` (the only I/O). Consumed by the wiring (Phase 3) + its tests.

#### Deep Dives
- Invariants: `createDoclingLoader({ convert })` — `convert` injected; the loader yields the mapped chunks; a convert failure raises a typed `LoaderError` (cause preserved, Rule 8). `createDoclingConvert(url)` fetches once from `/v1/result` (D2, single-use result). No docling npm import.

#### Concurrency tests
(none — single-threaded) — the loader awaits `convert` sequentially; the async poll loop has no shared mutable state.

#### Failure scenarios (see `## Failure scenarios`)
Covered: docling-serve timeout / 5xx / unreachable → typed `LoaderError` (the wiring in Phase 3 degrades to fast).

#### TDD
RED tests in `docling-loader.test.ts` (mock-free — inject `convert`) BEFORE implementation. Representative shapes:
`RED: test_loader_maps_injected_docling_document` asserts injected fixture → `expect(chunks.map(c=>c.meta.contentType)).toContain('table')`;
`RED: test_loader_convert_failure_raises_typed_LoaderError` asserts `await expect(collect(loader.load(buf))).rejects.toBeInstanceOf(LoaderError)`.
- `test_loader_maps_injected_docling_document` — inject `convert` returning the canned fixture → the loader yields text + table + image chunks (via mapDoclingToChunks).
- `test_loader_convert_failure_raises_typed_LoaderError` — inject a throwing `convert` → the loader raises `LoaderError` with the cause preserved (the wiring degrades; the loader itself fails typed).

#### Acceptance Criteria
- `pnpm --filter looprag test` exits 0 with the 2 new loader cases passing.
- `grep -cE "import .* from 'docling|require\('docling" packages/core/src/domain/loaders/docling-loader.ts` returns 0 (no docling npm dep — stdlib fetch only).
- `grep -c "LoaderError" packages/core/src/domain/loaders/docling-loader.ts` returns ≥ 1 (typed failure).

#### DoD
- `pnpm --filter looprag test` green; `typecheck` + `lint` clean.

## Phase 3: Opt-in wiring + fail-soft degrade + gated smoke

### T3.1 — route hi_res PDF to docling when configured; degrade to fast; gated real-service smoke

#### Objective
Wire `createDoclingLoader` into the hi_res PDF path ONLY when `LOOPKNOWLEDGE_DOCLING_URL` is set; on docling
failure degrade to the current `fast`/M3 path (no lost document); add a gated real-service smoke.

#### Why this step (action + reasoning — ReAct discipline)
1. **Action** — in `file-to-text.ts`, route `application/pdf` + `hi_res` to docling when configured
   (fail-soft to the existing path); add the gated integration smoke; update CHANGELOG.
2. **Why necessary now** — this is the wiring triad completion: **caller** (the ingest path uses docling for
   opt-in hi_res PDF), **integration test** (gated real-service smoke), **runtime observable** (the
   docling-sourced `content_type='table'` chunks). It follows Phase 2 (uses the loader).

#### Evidence
- `packages/api/src/server/ingest/file-to-text.ts:43,169` — the `MIME_TO_LOADER`/`isHiResMime` seam.
- `packages/api/src/server/handlers/documents.ts:74` — the `ingest_mode` gate (M4-v2).
- The M3 gated real-ffmpeg smoke precedent (`it.skipIf`).

#### Files to edit
- `packages/api/src/server/ingest/file-to-text.ts` — opt-in docling routing for hi_res PDF + fail-soft degrade.
- `packages/core/tests/integration/loaders/docling-smoke.integration.test.ts` (NEW) — gated real-service smoke.
- `CHANGELOG.md` — `[Unreleased] § Added`.

#### Deep file dependency analysis
- `file-to-text.ts` gains a conditional (config-gated) docling route for hi_res PDF; the default/fast + OOXML paths are unchanged (no regression). The smoke test hits a real docling-serve only when `LOOPKNOWLEDGE_DOCLING_URL` is set.

#### Deep Dives
- Invariants: docling used ONLY when `LOOPKNOWLEDGE_DOCLING_URL` set AND mime=application/pdf AND ingest_mode=hi_res; on docling `LoaderError` → degrade to the current hi_res/fast path (observable warn, never lost); dev + non-adopters unaffected (no config → current behavior exactly).

#### Concurrency tests
(none — single-threaded) — the ingest path is a sequential async generator; no shared mutable state.

#### Failure scenarios (see `## Failure scenarios`)
Covered: docling-serve unreachable/5xx during ingest → fail-soft degrade to the current path (document still ingested).

#### TDD
RED tests BEFORE implementation. Representative shapes:
`RED: test_hi_res_pdf_uses_docling_when_configured` asserts (with an injected docling loader/convert) that a hi_res PDF yields a `content_type='table'` chunk;
`RED: test_degrades_to_fast_when_docling_fails` asserts a failing docling convert → the doc still yields text chunks via the fallback.
Gated smoke (`docling-smoke.integration.test.ts`, `describe.skipIf(!process.env.LOOPKNOWLEDGE_DOCLING_URL)`):
- `test_real_docling_serve_extracts_pdf_tables` — against a live docling-serve, a table-heavy PDF yields ≥ 1 `content_type='table'` chunk. SKIPs cleanly when the service/URL is absent.

#### Acceptance Criteria
- `pnpm --filter looprag test` exits 0 including the routing + fail-soft-degrade cases.
- With no `LOOPKNOWLEDGE_DOCLING_URL`, the existing PDF ingest tests are unchanged (no regression) — `pnpm --filter looprag test` green without the var.
- The gated smoke `describe.skipIf`s cleanly when `LOOPKNOWLEDGE_DOCLING_URL` is unset (verified: the suite reports it skipped, not failed).
- `grep -c "LOOPKNOWLEDGE_DOCLING_URL" packages/api/src/server/ingest/file-to-text.ts` returns ≥ 1 (opt-in gate present).

#### DoD
- `pnpm --filter looprag test` + `test:integration` (smoke SKIPs without the service) green; `typecheck` + `lint` clean.
- `CHANGELOG.md` updated.

## Coverage Matrix

| Requirement (Goal / blueprint / M4 DoD) | Task | Status |
|---|---|---|
| DoclingDocument→LoadedChunk mapping (texts/tables/pictures) | T1.1 | Mapped |
| Drop PAGE_HEADER/FOOTER; flattened meta.table (D3) | T1.1 | Mapped |
| Our own docling types (no docling import — DIP) | T1.1 | Mapped |
| `createDoclingLoader({ convert })` injectable seam | T2.1 | Mapped |
| Async docling-serve client (submit→poll→result, stdlib fetch) | T2.1 | Mapped |
| Typed LoaderError on failure | T2.1 | Mapped |
| Opt-in via `LOOPKNOWLEDGE_DOCLING_URL` (no regression when absent) | T3.1 | Mapped |
| Fail-soft degrade to fast on docling failure (D4) | T3.1 | Mapped |
| Gated real-service smoke (SKIPs when absent) | T3.1 | Mapped |
| Zero new npm dependency | D1 + Dependencies | Mapped |
| `pnpm --filter looprag test` green (Goal metric) | Phase 4 | Mapped |

**Coverage: 11/11 (100%).**

## Global Definition of Done

- [ ] All tasks' DoD satisfied.
- [ ] `pnpm --filter looprag test` green (mock-free mapping + loader + routing/degrade tests).
- [ ] `test:integration` green — the docling smoke SKIPs cleanly without `LOOPKNOWLEDGE_DOCLING_URL`.
- [ ] No regression when docling is unconfigured (existing PDF ingest tests green without the var).
- [ ] `typecheck` + `lint` clean; no docling npm import in the domain (`grep` = 0).
- [ ] Zero new dependencies.
- [ ] `CHANGELOG.md` `[Unreleased] § Added` updated.
- [ ] Each changed file ≤ 500 LoC.

## Failure scenarios (when I/O external)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| docling-serve (HTTP, in-cluster) | timeout / 5xx / connection-reset / unreachable | unit: inject a `convert` that throws; wiring: force a docling `LoaderError` | `createDoclingLoader` raises a typed `LoaderError` (cause preserved); the ingest wiring degrades to the `fast` text path (document still ingested, observable warn) — never a 500 or a lost document (D4) |
| docling-serve (async poll) | poll returns "Task not found" (single-replica registry) | (documented; covered by the same typed-error → degrade path) | typed `LoaderError` → degrade to fast |

## Final Phase: Integration Validation (MANDATORY)

### Execution
1. `pnpm --filter looprag test` — unit tier (mapping + loader + routing/degrade, mock-free/injected).
2. `pnpm --filter looprag typecheck` + `lint` (assert no docling npm import in the domain).
3. `pnpm --filter looprag test:integration` — the docling smoke SKIPs cleanly without `LOOPKNOWLEDGE_DOCLING_URL` (and runs against a live docling-serve when the operator provides one).
4. No-regression check: run the existing PDF ingest tests with NO `LOOPKNOWLEDGE_DOCLING_URL` → identical behavior.
5. Failure-scenario pass: injected docling failure → assert degrade to fast (document still ingested).

### Acceptance Criteria
- [ ] `pnpm --filter looprag test` exits 0 and `pnpm --filter looprag test:integration` exits 0 with the docling smoke reported SKIPPED (not failed) when `LOOPKNOWLEDGE_DOCLING_URL` is unset.
- [ ] `pnpm --filter looprag test` exits 0 with no `LOOPKNOWLEDGE_DOCLING_URL` set (no-regression: existing PDF ingest tests unchanged).
- [ ] The `test_degrades_to_fast_when_docling_fails` case exits 0 — an injected docling failure still yields text chunks (fail-soft degrade).
- [ ] `grep -rcE "from 'docling|require\('docling" packages/core/src/domain/loaders/docling-map.ts packages/core/src/domain/loaders/docling-types.ts` returns 0 (no docling import in the domain).

### If Validation Fails
Return to the failing task's TDD; do NOT edit the plan mid-implementation (`rules/cycle-implement.md`).

## Honest scope note (Rule 3)

The `/implement` cycle ships the **integration CODE** (mapping + async client + loader + opt-in wiring +
fail-soft) with **deterministic fixture tests** — all green in-session. The **real docling-serve service**
(4–11 GB image) is NOT running in the dev container, so the gated real-service smoke SKIPs in-session (like
the M3 ffmpeg gated test); the end-to-end proof against a live docling-serve is an operator/ops step once the
service is deployed in-cluster. This is stated honestly, not worked around: the weak-coupling contract is
exactly what lets the code ship + be fully tested without the heavy service present.

## Owner-driven pivot addendum (2026-07-10) — tier-1 (geometry, zero-dep) primary + tier-2 (docling) opt-in

After the plan's docling backend (Phases 1–3, committed) was built as the weak-coupled opt-in tier, the
product owner chose the **parsimony-first** path: deliver a **zero-dependency pure-TS geometry table
reconstruction** as the PRIMARY `hi_res` PDF backend, keeping docling as an **opt-in tier-2 escalation**
(gated on `LOOPKNOWLEDGE_DOCLING_URL`, activated when the M0 harness shows the geometry heuristic is insufficient
on a real corpus). Added phase:

### T4.1 — tier-1: pure-TS geometry table reconstruction (the zero-dep hi_res DEFAULT)
- `packages/core/src/domain/loaders/pdf-tables.ts` (NEW, pure) — `reconstructTables(items)` detects aligned
  grids (≥ 3 rows, ≥ 2 left-aligned columns) from the M1 `PdfTextItem` coordinates + `gridToMarkdown`.
- `unpdf-loader.ts` hi_res path emits detected tables as `content_type='table'` chunks (markdown + grid);
  surrounding prose stays text; the fast tier is unchanged.
- 6 mock-free unit tests (aligned grid detected; prose/2-row-block NOT tables; table isolated from prose;
  empty) + a real-PDF integration test (uber 10-K: text stays coherent; honest heuristic ceiling on
  borderless tables). Zero new dependency.
- **Tiering:** hi_res PDF → docling when `LOOPKNOWLEDGE_DOCLING_URL` set (tier-2, best quality); else the geometry
  tier-1 (zero-dep default). This is the honest evidence-first design: ship the cheap thing, measure with
  M0, escalate only if needed.
