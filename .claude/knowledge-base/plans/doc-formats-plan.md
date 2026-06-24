---
slug: doc-formats
milestone_id: M8
created_at: 2026-06-24
goal: Add docx/pptx/xlsx/csv/image(OCR) loaders behind the existing Loader port + MIME_TO_LOADER dispatch — proven by green `pnpm -r test` incl. per-loader unit tests and the file-to-text dispatch test.
---

# Plan: Document format breadth (docx/pptx/xlsx/csv + OCR) — M8

> **v1.1** (2026-06-24) — absorbs `/edge-case-plan` items (see below).

## Goal

Add loaders for docx, pptx, xlsx, csv, and images (OCR) behind theo-rag's existing `Loader` port, register them in the `MIME_TO_LOADER` dispatch (so uploads of those types ingest end-to-end), reusing mature libraries (`officeparser`, `papaparse`, `tesseract.js`) — proven by a green `pnpm -r test` including per-loader unit tests (deterministic via injected parse/recognize seams) and the `file-to-text` dispatch test (incl. the 422 for unknown mimes).

## Context

ROADMAP.md § M8: ingestion is limited to txt/md/html/pdf — an adoption blocker. The DISCOVER cycle produced `knowledge-base/discoveries/blueprints/doc-formats-blueprint.md` (SHIPPABLE 98.3), which resolved: the minimal lib set (`officeparser` for docx+pptx+xlsx, `papaparse` for csv, `tesseract.js` for OCR), buffer-direct loaders (no temp files — EC-1 resolved: officeparser accepts Buffer), OCR best-effort + worker-terminate (EC-3), the `MIME_TO_LOADER` extension, and the sentinel-fixture test strategy. This plan implements the blueprint's 6 Recommendations.

Decisions resolved upstream (blueprint ADRs, re-expressed as this plan's ADRs D1–D3):
- **one-office-lib** — a single `createOfficeLoader` (officeparser) serves docx+pptx+xlsx (→ D1).
- **ocr-best-effort** — `createOcrLoader` terminates its worker (finally) + treats failure as empty, never a hard error (→ D2).
- **buffer-direct** — all loaders consume the Buffer directly (no temp files) (→ D3).

## Baseline Context

### Files that will be touched

| File | LoC today | Role |
|---|---|---|
| `packages/core/src/domain/loaders/office-loader.ts` (NEW) | 0 | docx/pptx/xlsx loader (officeparser; injected `parse` seam) |
| `packages/core/src/domain/loaders/office-loader.test.ts` (NEW) | 0 | Unit tests vs a fake parse |
| `packages/core/src/domain/loaders/csv-loader.ts` (NEW) | 0 | csv loader (papaparse → readable rows) |
| `packages/core/src/domain/loaders/csv-loader.test.ts` (NEW) | 0 | Unit tests (real csv buffer) |
| `packages/core/src/domain/loaders/ocr-loader.ts` (NEW) | 0 | image/OCR loader (tesseract.js; injected `recognize` seam; best-effort) |
| `packages/core/src/domain/loaders/ocr-loader.test.ts` (NEW) | 0 | Unit tests vs a fake recognize |
| `packages/core/src/domain/loaders/index.ts` | ~12 | Export the 3 new factories |
| `packages/core/package.json` | — | Add `officeparser`/`papaparse`/`tesseract.js` to optionalDependencies |
| `packages/api/src/server/ingest/file-to-text.ts` | ~60 | Extend `MIME_TO_LOADER` with the 5 mimes (1 office factory for 3) |
| `packages/api/src/server/ingest/file-to-text.test.ts` | exists | Add dispatch tests + 422 unknown-mime |
| `packages/core/tests/integration/loaders/*` (NEW) | 0 | Real-lib fixture tests (availability-gated) |

### Reference (read-only) — verified

| Reference | path:line | Proves |
|---|---|---|
| officeparser usage | `knowledge-base/references/anythingllm/collector/processSingleFile/convert/asOfficeMime.js:20` | `parseOffice(buffer)` text extraction |
| OCR worker lifecycle | `knowledge-base/references/anythingllm/collector/utils/OCRLoader/index.js` | createWorker→recognize→terminate |
| csv row rendering | `knowledge-base/references/anythingllm/collector/processSingleFile/convert/asXlsx.js:16-26` | rows → readable text |
| Loader to mirror | `packages/core/src/domain/loaders/txt-loader.ts` | `Loader<Buffer>` async-generator shape |
| Dispatch point | `packages/api/src/server/ingest/file-to-text.ts` | `MIME_TO_LOADER` + `isSupportedMime` + 422 |

### Current callers / dependents — verified

| Symbol | path:line | Used by |
|---|---|---|
| `MIME_TO_LOADER` / `isSupportedMime` / `fileToText` | `packages/api/src/server/ingest/file-to-text.ts` | `documents.ts:145,153` (multipart upload handler) |
| `Loader<Buffer>` port | `packages/core/src/domain/loaders/types.ts:34` | all loaders |

### Domain glossary

- **`Loader<Buffer>`** — `load(buf) → AsyncIterable<LoadedChunk>`; extracts text, does NOT chunk (the chunker does).
- **LoadedChunk** — `{ text, meta: { sourceUri, chunkIndex, pageNumber?, headingPath? } }`.
- **injected seam** — the loader takes an optional `parse`/`recognize` fn (default = lazy lib import) so unit tests stay deterministic (mirrors the M7 adapter client seam).
- **best-effort (OCR)** — a failed/empty recognition yields an empty result + warning, never throws (so one bad scan doesn't fail a multi-file ingest).

### Architecture boundaries affected

Per `rules/architecture.md`: loaders live in the domain (`packages/core/src/domain/loaders/`) behind the `Loader` port; the API dispatch (`file-to-text.ts`) is composition. New libs are `optionalDependencies` + lazy-imported (mirror `openai`/`@anthropic-ai/sdk`). No new layering.

## Prior Art & Related Work

- Internal blueprint: `knowledge-base/discoveries/blueprints/doc-formats-blueprint.md` (ADRs, 4 corners, SHIPPABLE 98.3).
- Reference: `anythingllm/collector` (asOfficeMime/asXlsx/OCRLoader prior art).
- Internal precedent: the txt/md/html/unpdf loaders + the M7 injected-client seam.

## ADRs

### D1 — One `officeparser` loader for docx + pptx + xlsx

**Decision:** `createOfficeLoader` (officeparser) serves all three OOXML mimes; an injected `parse(buf) → Promise<string>` seam (default lazy officeparser, extracting text from its v7 AST) keeps unit tests deterministic.

**Rationale:** Rule 9 + DRY — one MIT lib over three; RAG needs text. Injected seam mirrors the M7 adapter pattern for testability.

**Alternatives considered:** per-format libs (rejected — more deps); langchain loaders (rejected — heavy).

### D2 — OCR best-effort + worker-terminated

**Decision:** `createOcrLoader` (tesseract.js) always `terminate()`s the worker (finally), treats failed/empty recognition as an empty `LoadedChunk` + stderr warning (never throws), default lang `eng`; injected `recognize(buf) → Promise<string>` seam.

**Rationale:** EC-3 — OCR is heavy/slow/flaky; a bad scan must not fail a multi-file ingest; the worker must not leak in the long-running ingest worker.

**Alternatives considered:** throw on OCR failure (rejected — fails whole ingest); shared worker (deferred — per-invocation is simpler + safe).

### D3 — Buffer-direct (no temp files)

**Decision:** all loaders consume the `Buffer` directly (officeparser buffer support, papaparse string, tesseract buffer).

**Rationale:** EC-1 resolved — the port is buffer-based; temp files add fs failure modes. anythingllm uses paths only because its collector is file-based.

**Alternatives considered:** temp-file shim (rejected — unnecessary).

## Dependencies

### New — to be introduced (optionalDependencies)

| Package | Version | Ecosystem | Rule 9 rationale | Why |
|---|---|---|---|---|
| `officeparser` (NEW) | `^7.2.1` | npm | Evaluated: mammoth+exceljs+pptx-lib (more deps); langchain (heavy) | One MIT lib → docx+pptx+xlsx text; accepts Buffer |
| `papaparse` (NEW) | `^5.5.4` | npm | Evaluated: hand-split csv (rejected — quoting/escaping edge cases) | Robust MIT csv parser |
| `tesseract.js` (NEW) | `^7.0.0` | npm | Evaluated: native tesseract binding (rejected — system dep); cloud OCR (rejected — external API) | Pure-JS Apache-2.0 OCR |

## Dependency Graph

```
P1 (office-loader)  ─┐
P2 (csv-loader)     ─┤ (P1,P2,P3 independent)
P3 (ocr-loader)     ─┘
        ▼
P4 (wire MIME_TO_LOADER + exports)   (needs P1+P2+P3 factories)
        ▼
P5 (Integration Validation: real-fixture tests + file-to-text dispatch + deps-audit + pnpm -r)
```

## Phase 1 — Office loader (docx/pptx/xlsx)

### T1.1 — `createOfficeLoader` (officeparser, injected seam)

#### Why this step
**Action:** implement `createOfficeLoader(opts?: { parse?: (buf: Buffer) => Promise<string> }): Loader<Buffer>`; default `parse` lazy-imports officeparser and extracts plain text from its v7 AST; `load` yields one `LoadedChunk`; wrap errors in `LoaderError`.
**Reasoning:** blueprint Q1 + ADR D1. officeparser unifies the 3 OOXML formats; the injected seam makes unit tests deterministic without real binary parsing.

#### Files to edit
- `packages/core/src/domain/loaders/office-loader.ts` (NEW), `office-loader.test.ts` (NEW), `index.ts` (export)

#### Deep file dependency analysis
Mirrors `txt-loader.ts` (async-generator `Loader<Buffer>`). Default parse imports `officeparser`; pin the exact v7 text-extraction call (`parseOffice` → AST → text) at implement time against `node_modules/officeparser`.

#### TDD
- **RED (fake parse):** `test_yields_single_chunk_with_extracted_text`; `test_empty_text_yields_no_chunk`; `test_wraps_parse_error_in_LoaderError`; `test_sets_sourceUri_from_opts`.
- **GREEN:** implement + pin the real text-extraction call.
- **REFACTOR:** extract the AST→text helper.

#### Concurrency tests
(none — single-threaded) — one buffer per load.

#### Acceptance criteria
- `assert` `load(buf)` yields one chunk whose `text` `equals` the parsed text (`pnpm --filter @usetheo/rag test`).
- Parse failure → `LoaderError`.

#### DoD
- `pnpm --filter @usetheo/rag test` green; typecheck clean.

## Phase 2 — CSV loader

### T2.1 — `createCsvLoader` (papaparse → readable rows)

#### Why this step
**Action:** `createCsvLoader(): Loader<Buffer>` parses the buffer with papaparse and renders rows as readable text (cells joined, rows newline-separated) into one `LoadedChunk`.
**Reasoning:** blueprint Q3 — papaparse handles quoting/escaping robustly (Rule 9); readable rows beat raw csv for retrieval.

#### Files to edit
- `packages/core/src/domain/loaders/csv-loader.ts` (NEW), `csv-loader.test.ts` (NEW), `index.ts` (export)

#### Deep file dependency analysis
papaparse is synchronous on a string; mirrors `txt-loader` shape. Real csv buffer in tests (no seam needed — papaparse is pure).

#### TDD
- **RED:** `test_renders_rows_as_readable_text` (real csv with quoted cells → assert sentinel + row structure); `test_empty_csv_yields_no_chunk`; `test_handles_quoted_commas_and_newlines`.
- **GREEN:** implement.
- **REFACTOR:** extract the row-render helper.

#### Concurrency tests
(none — single-threaded) — pure parse.

#### Acceptance criteria
- A quoted-comma csv parses correctly; `assert` text `contains` the cell values intact.

#### DoD
- `pnpm --filter @usetheo/rag test` green.

## Phase 3 — OCR loader (best-effort)

### T3.1 — `createOcrLoader` (tesseract.js, terminate + best-effort)

#### Why this step
**Action:** `createOcrLoader(opts?: { recognize?: (buf) => Promise<string>, language?: string }): Loader<Buffer>`; default `recognize` lazy `createWorker(lang)` → `worker.recognize(buf)` → `ret.data.text` → `worker.terminate()` in a `finally`; failure/empty → empty result + stderr warning (never throw).
**Reasoning:** blueprint Q2 + ADR D2 — OCR best-effort + worker-terminated; injected seam for deterministic tests.

#### Files to edit
- `packages/core/src/domain/loaders/ocr-loader.ts` (NEW), `ocr-loader.test.ts` (NEW), `index.ts` (export)

#### Deep file dependency analysis
Default uses `tesseract.js` `createWorker`. The seam (`recognize`) is the unit-test injection point. `terminate()` must run even on recognize failure (finally).

#### TDD
- **RED (fake recognize):** `test_yields_chunk_with_ocr_text`; `test_recognize_failure_yields_no_chunk_and_does_not_throw` (best-effort); `test_empty_ocr_text_yields_no_chunk`; (worker-terminate is covered by the default-path integration test, since the seam bypasses the worker).
- **GREEN:** implement with the finally-terminate in the default recognize.
- **REFACTOR:** isolate the default tesseract recognize (with terminate) from the loader logic.

#### Concurrency tests
(none — single-threaded) — one worker created + terminated per load.

#### Acceptance criteria
- Fake recognize → `assert` `load(buf)` yields one chunk whose `text` `equals` the OCR text (`pnpm --filter @usetheo/rag test`).
- recognize throws → `assert` `load` does NOT throw and yields zero chunks (best-effort); a warning is logged to stderr.

#### DoD
- `pnpm --filter @usetheo/rag test` green; typecheck clean.

## Phase 4 — Wire the dispatch

### T4.1 — Extend `MIME_TO_LOADER` + exports + 422

#### Why this step
**Action:** add the 5 mimes (docx/pptx/xlsx → `createOfficeLoader`, csv → `createCsvLoader`, png/jpeg → `createOcrLoader`) to `MIME_TO_LOADER`; export the 3 factories from `loaders/index.ts`. **EC-1 (absorbed):** the 422 `supported` list in `documents.ts:145` is HARDCODED and does NOT derive from the map — export `SUPPORTED_MIMES = Object.keys(MIME_TO_LOADER)` from `file-to-text.ts` and consume it in `documents.ts` so the error body never drifts. `isSupportedMime` already derives from the map.
**Reasoning:** blueprint Q5 — the dispatch is the integration point; additive map entries + single-source-of-truth for the supported list (drift guard, mirrors M4 parity).

#### Files to edit
- `packages/api/src/server/ingest/file-to-text.ts` (+ export `SUPPORTED_MIMES`), `file-to-text.test.ts`; `packages/api/src/server/handlers/documents.ts` (consume `SUPPORTED_MIMES` in the 422); `packages/core/src/domain/loaders/index.ts`

#### Deep file dependency analysis
`MIME_TO_LOADER` is `Record<mime, () => AnyLoader>`. The office factory is reused for 3 mimes. `documents.ts:145` reads the supported list from the map.

#### TDD
- **RED:** `test_dispatches_docx_pptx_xlsx_to_office_loader`; `test_dispatches_csv_to_csv_loader`; `test_dispatches_png_jpeg_to_ocr_loader`; `test_unknown_mime_still_throws_FileParseError`; `test_isSupportedMime_true_for_new_mimes`.
- **RED (EC-2 drift guard):** `test_422_supported_list_matches_dispatch_map` — an unknown-mime upload's 422 body `supported` array `equals` `SUPPORTED_MIMES` (== `Object.keys(MIME_TO_LOADER)`), so the error never drifts from the dispatch.
- **GREEN:** extend the map; export `SUPPORTED_MIMES`; consume it in `documents.ts`.
- **REFACTOR:** keep the office factory single-sourced for the 3 mimes.

#### Concurrency tests
(none — single-threaded) — synchronous map dispatch.

#### Acceptance criteria
- Each new mime resolves to the right loader; unknown mime → `FileParseError`; `isSupportedMime` true for the 5.

#### DoD
- `pnpm --filter @usetheo/rag-api test` green; typecheck clean.

## Phase 5 — Integration Validation

### T5.1 — Real-fixture tests + dispatch + gates

#### Why this step
**Action:** real-lib integration tests against committed minimal sentinel-bearing fixtures (a real .docx/.xlsx/.csv at minimum; .pptx + .png if feasible), availability-gated (skip if the optional dep/wasm is unavailable offline); run `/deps-audit doc-formats` + `pnpm -r`.
**Reasoning:** blueprint Q6 + EC-2 — prove REAL extraction (not just the injected-seam logic). csv is a full real test (papaparse is bundled, no download).

#### Files to edit
- `packages/core/tests/integration/loaders/office-loader.test.ts` (NEW), `csv` real test (can be a unit test — no download), `ocr-loader.test.ts` (NEW, gated)

#### Failure-scenarios chaos pass
Covered by T1.1/T3.1 error tests (parse/recognize failure → LoaderError / best-effort empty) + T4.1 unknown-mime 422.

#### Concurrency tests
(none — single-threaded)

#### Acceptance criteria
- Real officeparser extracts the sentinel from a committed .docx fixture (gated if dep absent).
- `/deps-audit doc-formats` ∈ {PASS, PASS_WITH_CAVEATS}; `pnpm -r test`/`typecheck`/`lint` `exit 0`; CHANGELOG updated.

#### DoD
- `python3 .claude/skills/implement/scripts/run_validation.py doc-formats` `exit 0`.

## Coverage Matrix

| Requirement (Goal / ROADMAP M8 DoD / blueprint) | Task(s) |
|---|---|
| docx/pptx/xlsx loader via mature lib | T1.1 |
| csv loader (readable rows) | T2.1 |
| image/OCR loader (best-effort) | T3.1 |
| MIME_TO_LOADER dispatch + content-type routing + 422 unknown | T4.1 |
| 422 supported list derives from the map (no drift — EC-1/EC-2) | T4.1 |
| each format ingest→chunk→embed→retrieve end-to-end | T4.1 (dispatch) + T5.1 (real extraction) |
| integration tests per format (fixtures) | T5.1 |
| `/deps-audit` PASS; `pnpm -r` green; CHANGELOG | T5.1 |
| buffer-direct, no temp files (EC-1/D3) | T1.1, T3.1 |
| OCR best-effort + worker-terminate (EC-3/D2) | T3.1 |

**Coverage: 10/10 requirements mapped (100%).**

## Failure scenarios

External I/O: the parsing libs (officeparser/tesseract decode bytes; tesseract downloads a model). Per `rules/testing.md`:

| Dependency | Failure mode | Test reproduces | Expected |
|---|---|---|---|
| officeparser | corrupt/invalid office bytes | fake parse throws | `LoaderError` wrapping (T1.1) |
| tesseract.js | recognize fails / unreadable image | fake recognize throws | best-effort: NO throw, NO chunk, warning (T3.1) |
| papaparse | malformed csv | real malformed csv buffer | parses best-effort or yields partial; no crash (T2.1) |
| dispatch | unknown mime | `fileToText(buf,'application/zip',…)` | `FileParseError` (T4.1) |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| OCR heavy (wasm + model download) + slow | Medium | best-effort + worker-terminate (D2); async on the ingest worker; documented first-run cost | implementer |
| officeparser xlsx returns flat text (loses structure) | Low | accepted for RAG (EC-4); port makes a structured swap localized later | implementer |
| New deps (CVE/maintenance) | Medium | optionalDependencies + `/deps-audit` + pinned; direct OSV clean | implementer |
| Real-fixture generation for binary formats | Low | injected-seam unit tests cover logic; real-lib integration gated; csv fully real | implementer |

## Unresolved Questions

(none — every decision is resolved at plan time. The lib set and buffer support are resolved by the discovery; the only implement-time pin is the officeparser v7 text-extraction call, handled in T1.1 against the installed package.)

## Global Definition of Done

- All tasks' DoD met; Coverage Matrix 100%.
- `pnpm -r test`/`typecheck`/`lint` `exit 0`; each new loader unit-tested; csv real-tested; office/ocr real extraction proven (gated).
- `/deps-audit doc-formats` ∈ {PASS, PASS_WITH_CAVEATS}.
- File-size budget: every new file ≤ 500 LoC (`architecture.md`).
- Quality gates: lint clean, no symbol fabrication, every new export has a caller or test.
- CHANGELOG `[Unreleased] § Added` updated.
- `run_validation.py doc-formats` `exit 0`; `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

Phase 5 (T5.1) IS the integration-validation phase: real-lib extraction proves the loaders work against the actual formats; the file-to-text dispatch test proves routing + the 422; `run_validation.py` consolidates the gates. Not complete until `run_validation.py doc-formats` exits 0.
