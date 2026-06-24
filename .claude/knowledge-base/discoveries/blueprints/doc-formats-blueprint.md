# Blueprint: Document format breadth (docx/pptx/xlsx/csv + OCR) — M8

> Technical blueprint for M8 — add loaders for docx, pptx, xlsx, csv, and images (OCR) behind looprag's existing `Loader` port + the `MIME_TO_LOADER` dispatch, reusing mature libraries. Answers all 6 research questions in `doc-formats-plan.md` with verified citations. Produced 2026-06-24.

## Context

ROADMAP.md § M8: ingestion is limited to txt/md/html/pdf — an enterprise adoption blocker. The `Loader` port (`packages/core/src/domain/loaders/types.ts:34`) + the dispatch (`packages/api/src/server/ingest/file-to-text.ts` — `MIME_TO_LOADER` + `isSupportedMime` + the 422 unsupported error) already exist, so M8 is additive. References: `anythingllm/collector` (multi-format + OCR prior art) + the in-repo loaders.

## Objective

Enable M8's `/to-plan` to ship docx/pptx/xlsx/csv/image loaders with zero rework, by resolving: the minimal mature-lib set (`officeparser` + `papaparse` + `tesseract.js`), each format's → `LoadedChunk` mapping, the OCR best-effort/worker lifecycle, the `MIME_TO_LOADER` + mime-list extension, and the sentinel-fixture test strategy. Success = `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS, every decision citation-backed.

## Coverage Corner 1 — Integration Tests

**Q6 — binary-fixture testing.** The existing `packages/api/src/server/ingest/file-to-text.test.ts` is the pattern: feed a Buffer + mime → assert extracted text. For M8, commit tiny real fixtures (a .docx/.pptx/.xlsx/.csv/.png, each < a few KB) each embedding a **sentinel** string (e.g. `LOOPKNOWLEDGE_FIXTURE_OK`); the loader/file-to-text test asserts `extractedText.includes('LOOPKNOWLEDGE_FIXTURE_OK')` — proving real extraction, not an empty pass (EC-2). For the OCR png, render the sentinel as high-contrast plain text so tesseract reads it deterministically. Co-located unit tests per loader (`<loader>.test.ts`) mirror the existing loader test convention; the file-to-text test covers the dispatch + the 422 for unknown mimes. OCR test may be env/CI-gated if model download is unavailable offline — decide at implement time; prefer a committed traineddata-free assertion or mark it `it.skipIf`.

## Coverage Corner 2 — Dependencies

**Q4 — versions / licenses / CVE.**

| Dep | Version | License | Role | Notes |
|---|---|---|---|---|
| `officeparser` | `^7.2.1` | MIT | docx + pptx + xlsx → text | accepts Buffer/ArrayBuffer/Uint8Array (no temp file); v7 `parseOffice` returns an AST |
| `papaparse` | `^5.5.4` | MIT | csv → rows → text | robust quoting/edge-case handling |
| `tesseract.js` | `^7.0.0` | Apache-2.0 | image (png/jpg) → OCR text | wasm + per-language trained-data download on first use; heavy + slow |

Direct OSV query (per package, at the resolved version) → **clean (no advisories)** for all three. Authoritative transitive CVE check is `/deps-audit doc-formats` at the plan phase (isolated install + `osv-scanner` + `npm audit`, as for M6/M7). All three go in `optionalDependencies` (mirror `openai`/`@anthropic-ai/sdk` — install only what you use). The tesseract wasm/model bytes are runtime downloads, not an npm CVE surface.

## Coverage Corner 3 — Tools

**Q5 — extend `MIME_TO_LOADER` + `isSupportedMime` + the 422 list** (`packages/api/src/server/ingest/file-to-text.ts`). The map is `Record<mime, () => Loader>`; M8 adds entries:

| MIME | Loader (NEW) | Lib |
|---|---|---|
| `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (docx) | `createOfficeLoader` | officeparser |
| `application/vnd.openxmlformats-officedocument.presentationml.presentation` (pptx) | `createOfficeLoader` | officeparser |
| `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (xlsx) | `createOfficeLoader` | officeparser |
| `text/csv` | `createCsvLoader` | papaparse |
| `image/png`, `image/jpeg` | `createOcrLoader` | tesseract.js |

`isSupportedMime` (derived from the map keys) + the 422 `unsupported_file_type` `supported` array update automatically when the map grows. One office loader factory serves all three OOXML mimes (DRY, ADR D1).

## Coverage Corner 4 — Techniques

**Q1 — officeparser → `Loader`.** `officeparser` v7 `parseOffice(buffer, config?)` accepts a `Buffer` directly (EC-1 resolved — README "File Buffers & ArrayBuffers"). v7 returns an **AST**; plain text is obtained via the documented text generation (`OfficeGenerator.generate(ast, 'text')` or the config that yields text — pin the exact call at implement time against `node_modules/officeparser`). The `createOfficeLoader` maps the whole document to a single `LoadedChunk` (`{ text, meta: { sourceUri, chunkIndex: 0 } }`) — the downstream chunker (heading-aware/recursive) splits it; the loader's job is text extraction, not chunking (matches the unpdf/txt loaders). anythingllm precedent: `asOfficeMime.js:20`.

**Q2 — OCR → `Loader` (best-effort, worker-terminated).** tesseract.js v7 (`OCRLoader/index.js` precedent): `const worker = await createWorker('eng'); const ret = await worker.recognize(buffer); const text = ret.data.text; await worker.terminate();`. `createOcrLoader` rules (EC-3): (a) **always `terminate()`** the worker in a `finally` (no leak), (b) **best-effort** — on recognize failure or empty result, emit an empty/low `LoadedChunk` with a stderr warning rather than throwing, so one bad scan never fails a multi-file ingest, (c) language default `eng`, configurable; (d) document the first-run model-download + per-image latency. OCR is the riskiest format — isolated behind the port + run in the existing pg-boss ingest worker (off the request path).

**Q3 — csv → `Loader`.** `createCsvLoader` uses `papaparse` to parse rows, then renders each row as readable text (cells joined, rows newline-separated — the `asXlsx.js:16-26` pattern) into one `LoadedChunk`. This beats dumping raw csv (papaparse handles quoting/escaping robustly — Rule 9). The trivial alternative (route `text/csv` to the existing txt loader) is rejected: it loses row readability for retrieval.

## Cross-cutting Comparison

| Format | anythingllm | looprag M8 (decision) |
|---|---|---|
| docx | langchain `DocxLoader` (wraps mammoth) | `officeparser` direct (Rule 9 — no langchain) |
| pptx / office mime | `officeparser` (`asOfficeMime.js`) | `officeparser` (same) |
| xlsx | `node-xlsx` (structured rows) | `officeparser` flat text (DRY; structured deferred — EC-4) |
| csv | (n/a) | `papaparse` → readable rows |
| image | `OCRLoader` (tesseract) | `tesseract.js` best-effort + terminate |
| input | file path (writes upload to disk) | **Buffer direct** (no temp file — port contract) |

## ADRs

### D1 — One `officeparser` loader for docx + pptx + xlsx (not three libs)

**Decision:** a single `createOfficeLoader` (officeparser) serves all three OOXML mimes.

**Rationale:** Rule 9 + DRY — one MIT lib covers three formats; RAG needs text, not cell/slide formatting. Three per-format libs (mammoth + a pptx lib + exceljs) add deps + surface for marginal gain.

**Alternatives considered:** per-format libs (rejected — more deps); langchain loaders (rejected — heavy, against native-impl precedent).

### D2 — OCR is best-effort + worker-terminated

**Decision:** `createOcrLoader` always terminates its tesseract worker (finally) and treats a failed/empty recognition as an empty `LoadedChunk` + warning, never a hard failure.

**Rationale:** EC-3 — OCR is heavy/slow/flaky on poor scans; a bad image must not fail a multi-file ingest. Worker leak would exhaust memory in the long-running worker.

**Alternatives considered:** throw LoaderError on OCR failure (rejected — fails the whole ingest for one bad scan); keep one shared worker (deferred — per-invocation worker is simpler + safe; optimize only if measured).

### D3 — Buffer-direct (no temp files)

**Decision:** all new loaders consume the `Buffer` directly (officeparser buffer support, papaparse string, tesseract buffer).

**Rationale:** EC-1 resolved — the port is buffer-based; temp files add fs failure modes + cleanup. anythingllm writes to disk only because its collector is file-path-based; we are not.

**Alternatives considered:** temp-file shim (rejected — unnecessary given buffer support).

## Recommendations

1. **Deps (optionalDependencies):** `officeparser@^7.2.1`, `papaparse@^5.5.4`, `tesseract.js@^7.0.0`. Run `/deps-audit doc-formats`.
2. **`createOfficeLoader`** (`packages/core/src/domain/loaders/office-loader.ts`) — officeparser buffer → text (pin the v7 AST→text call) → one `LoadedChunk`; `LoaderError` wrapping. Serves docx/pptx/xlsx.
3. **`createCsvLoader`** (`csv-loader.ts`) — papaparse → readable rows → one `LoadedChunk`.
4. **`createOcrLoader`** (`ocr-loader.ts`) — tesseract createWorker→recognize→terminate (finally), best-effort, lang default `eng`.
5. **Extend `file-to-text.ts`** `MIME_TO_LOADER` with the 5 mimes (D1: one office factory for 3) + export the loaders from `loaders/index.ts`.
6. **Tests:** sentinel-bearing tiny fixtures per format; co-located loader unit tests + file-to-text dispatch test (incl. 422 unknown mime); OCR test `it.skipIf` if offline model download is an issue.

### Blocked questions

None — all 6 answered with verified citations.
