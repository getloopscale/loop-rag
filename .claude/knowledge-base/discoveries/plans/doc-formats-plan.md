# Discovery Plan: Document format breadth (docx/pptx/xlsx/csv + OCR) — M8

> **Version 1.1** (2026-06-24 — absorbed `/discover-edge-cases`: EC-1 RESOLVED — `officeparser` v7 accepts `Buffer`/`ArrayBuffer`/`Uint8Array` directly (README "File Buffers & ArrayBuffers"), so the buffer-based loader needs NO temp file; NEW detail to pin in execute: v7 API is `parseOffice(input, config?)` returning an **AST** (not the old `parseOfficeAsync`), so plain text comes from the AST/`OfficeGenerator.generate(ast,'text')` — confirm the exact text-extraction call at implement time. EC-2/3/4 (sentinel fixtures, OCR best-effort+terminate, xlsx flat-text trade-off) recorded. CVE: officeparser/papaparse/tesseract.js direct OSV query = clean.)
>
> **Version 1.0** — Investigate how to add loaders for docx, pptx, xlsx, csv, and images (OCR) behind theo-rag's existing `Loader` port + the `MIME_TO_LOADER` dispatch in `file-to-text.ts`, reusing mature libraries (Rule 9). Studies `anythingllm/collector` (multi-format prior art: asDocx/asOfficeMime/asXlsx/asImage/OCRLoader) + the in-repo loaders (unpdf/txt/md/html) to decide the minimal lib set (unified `officeparser` vs per-format), the OCR lifecycle, and the per-format → `LoadedChunk` mapping. Output blueprint enables M8's `/to-plan`.

**Slug:** `doc-formats`
**Owner:** paulohenriquevn
**Created:** 2026-06-24
**Time budget:** 3h (anythingllm collector: 1.5h, in-repo loaders + file-to-text: 1h, lib docs: 0.5h)

## Context

ROADMAP.md § M8 makes ingestion beyond txt/md/html/pdf an adoption blocker. The `Loader` port (`packages/core/src/domain/loaders/types.ts:34` — `load(input) → AsyncIterable<LoadedChunk>`) and the dispatch (`packages/api/src/server/ingest/file-to-text.ts` — `MIME_TO_LOADER` + `isSupportedMime` + the 422 unsupported error) already exist, so M8 is additive: new loaders + map entries. Two decisions make discovery worthwhile: (a) **lib selection** — `officeparser` (MIT, one dep) covers docx+pptx+xlsx→text, vs per-format (`mammoth`/`exceljs`/a pptx lib); which minimizes deps while preserving RAG-useful text? (b) **OCR** — `tesseract.js` (Apache-2.0) is heavy (wasm + ~lang-model download) and slow; how to wire it best-effort + async without blocking the ingest worker. Boundaries: `.claude/rules/architecture.md` (loaders are domain, behind the port; the API dispatch is composition); `.claude/rules/testing.md` (binary-format loaders need real fixtures).

## Objective

Let M8's `/to-plan` decide, with citations: the minimal mature-lib set + each format's → `LoadedChunk` mapping; the OCR async/best-effort lifecycle; the `MIME_TO_LOADER` extension + the mime list; and the binary-fixture test strategy.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison (unified `officeparser` vs per-format libs; anythingllm's choices vs ours)
- [ ] ≥ 1 concrete decision proposal per question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/anythingllm/` | `collector/processSingleFile/convert/{asDocx,asOfficeMime,asXlsx,asImage}.js`, `collector/utils/OCRLoader/` | Mature multi-format + OCR prior art (real lib usage) |
| (in-repo) `packages/core/src/domain/loaders/` + `packages/api/src/server/ingest/file-to-text.ts` | the existing loaders + the dispatch map | The contract + integration point M8 extends |

### Out-of-Scope (explicit)

| Item | Why excluded |
|---|---|
| anythingllm's langchain `DocxLoader` usage (asDocx.js) | We use `officeparser` directly (Rule 9 — no langchain dependency) |
| audio / epub / mbox formats (anythingllm has them) | Not in M8's DoD (docx/pptx/xlsx/csv/images only) |
| PDF bbox ingest (`r4-api-elements-pdf-bbox-ingest-unpdf-worker` backlog) | Separate deferred item; PDF text already works via unpdf |
| Any project NOT cloned into `references/` | Cross-Project Rule |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** anythingllm collector 1.5h; in-repo loaders + file-to-text 1h; lib docs 0.5h.

**Rationale:** anythingllm is the richest multi-format prior art; the in-repo contract is small; lib APIs are well-documented.

**Stop condition — per question:** Fase A empty after 3 retries → BLOCKED, continue. Never fabricate (Rule 3).

### D2 — Prefer the minimal mature-lib set

**Decision:** lean toward `officeparser` (docx+pptx+xlsx) + `papaparse` (csv) + `tesseract.js` (OCR) = 3 deps for 5 formats; confirm in execute.

**Rationale:** Rule 9 + DRY — one office lib over three; all MIT/Apache-2.0. Alternatives (`mammoth`+`exceljs`+pptx-lib) add deps for marginal structure gain (RAG needs text, not cell formatting).

**Alternatives considered:** per-format libs (more deps); langchain loaders (rejected — heavy, against native-impl precedent).

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A | Fase B | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does `officeparser` extract text from docx/pptx/xlsx, and how does anythingllm wire it (`asOfficeMime.js`)? How does it map to one `Loader.load → AsyncIterable<LoadedChunk>`? | techniques | `anythingllm` | Read `collector/processSingleFile/convert/asOfficeMime.js` | Capture the `parseOfficeAsync(buffer)` call shape + text output; decide single-chunk vs split mapping | officeparser usage + the docx/pptx/xlsx→LoadedChunk mapping, with citations |
| Q2 | How is OCR wired (tesseract via `OCRLoader`) — worker lifecycle, language model, async, and best-effort failure? How to map an image buffer → `LoadedChunk`? | techniques | `anythingllm` | Read `collector/utils/OCRLoader/index.js` + `asImage.js` | Capture `createWorker`/`recognize` lifecycle, model handling, termination; map to a best-effort Loader | OCR loader design (async, terminate worker, best-effort) + LoadedChunk mapping, with citations |
| Q3 | How should csv become RAG-useful text — `papaparse` rows vs routing to the existing txt loader? | techniques | `anythingllm`, in-repo | Read `asXlsx.js` (row→text rendering) + `loaders/txt-loader.ts` | Decide: papaparse → per-row readable text vs trivial txt passthrough | csv→text rule + citation |
| Q4 | What are the versions/licenses/CVE/transitive surface for `officeparser`, `papaparse`, `tesseract.js` (esp. tesseract's wasm + model download)? | deps | (npm/osv) | `npm view` + `osv-scanner` on an isolated install | Confirm permissive licenses + CVE count + the tesseract weight | deps-audit seed + the OCR-weight caveat |
| Q5 | How to extend `MIME_TO_LOADER` + `isSupportedMime` + the 422 list in `file-to-text.ts`, and which exact MIME types map to each loader? | tools | in-repo | Read `packages/api/src/server/ingest/file-to-text.ts` | Capture the map shape + the docx/pptx/xlsx/csv/png/jpeg mime strings | the exact map extension + mime list, with citations |
| Q6 | How are binary-format loaders tested (fixtures), following the existing loader + file-to-text test pattern? | tests | in-repo | Read an existing loader test (`unpdf-loader` or `file-to-text` test) | Determine fixture strategy: commit tiny real docx/xlsx/png fixtures vs generate; assert extracted text | the fixture + assertion plan, with citations |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q6 | Covered |
| Dependencies | Q4 | Covered |
| Tools | Q5 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)** — each corner 1–3 questions.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | declared reference path exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A | ≥ 1 hotspot OR 3 retries | Mark Qx BLOCKED "Fase A exhausted", continue |
| After answering Qx | section has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Before promising complete | all 4 corners populated | Refuse promise, continue |

## Acceptance Criteria

- [ ] All 6 questions answered OR BLOCKED with reason
- [ ] Every citation resolves to a real path in `references/` or the in-repo tree
- [ ] Blueprint has: lib set + per-format LoadedChunk mappings, OCR async/best-effort lifecycle, MIME map extension + mime list, fixture test plan
- [ ] ≥ 1 ADR (expected: unified-office-lib vs per-format; OCR best-effort; csv rendering)
- [ ] `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS

## Global Definition of Done

Per `.claude/rules/discover-blueprint-golden-rule.md`: 4 coverage corners populated, zero fabricated citations, ≥ 1 ADR.
