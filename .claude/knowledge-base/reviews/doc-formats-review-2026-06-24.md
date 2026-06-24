# Review — M8 doc-formats (docx/pptx/xlsx/csv/image-OCR loaders)

**Date:** 2026-06-24
**Slice:** M8 — document format breadth behind the existing `Loader` port + upload dispatch
**Implementation:** commit `1fab5b1` → absorption `<this commit>`
**Reviewers:** 5 specialist agents (architecture, tests, cross-validation, domain/format-correctness, wiring)

## Verdict matrix (initial)

| Reviewer | Verdict | BLOCKER | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|---|
| architecture | **NEEDS_FIXES** | 0 | 1 | 0 | 2 | 2 |
| tests | READY_TO_MERGE | 0 | 0 | 2 | 2 | 0 |
| cross-validation | READY_TO_MERGE | 0 | 0 | 0 | 2 | 2 |
| domain (format-correctness) | READY_TO_MERGE | 0 | 0 | 1 | 2 | 0 |
| wiring | READY_TO_MERGE | 0 | 0 | 0 | 0 | 1 |

0 BLOCKER. Domain verified every loader→lib mapping against the REAL installed lib types (officeparser `parseOffice`+`generate('text')`, papaparse quoting, tesseract v7 worker lifecycle) and confirmed the office integration test exercises the genuine (non-faked) officeparser path. Wiring confirmed no orphan exports + the OCR worker is always terminated.

## Convergent finding + resolution (absorbed 2026-06-24)

| Finding | Sev | Reviewer(s) | Action |
|---|---|---|---|
| **csv-loader eagerly top-level-imports `papaparse` (an optionalDependency).** Because the loaders barrel re-exports it and `file-to-text.ts` imports the barrel, ANY consumer of `@usetheo/rag/loaders` eagerly resolves papaparse → `MODULE_NOT_FOUND` for an install that didn't opt into the optional dep, even when never ingesting CSV. office/ocr lazy-import correctly. | **HIGH** (architecture) | architecture | **FIXED** — csv-loader now `await import('papaparse')` inside `load` (lazy, consistent with office/ocr + the M7 provider seams); type-only `import type { ParseResult }`. |
| pptx has a dispatch entry + shares the officeparser path but no real-extraction fixture/test | MEDIUM (domain) + LOW (cross-val) | domain + cross-validation | **FIXED** — added a committed minimal real `sample.pptx` fixture + `extracts the sentinel from a real .pptx` integration test (real officeparser, sentinel verified). |
| 422 drift-guard was only module-level; the HTTP 422 body derivation was unguarded by a behavioral test | MEDIUM (tests) | tests | **FIXED** — added a contract test: upload `application/zip` → 422 `unsupported_file_type` whose `supported` array deep-equals `SUPPORTED_MIMES` (and contains the new `text/csv`/`image/png`). |
| csv test `'THEORAG'.slice(0,0)` dead artifact; malformed/ragged csv untested | LOW (tests) | tests | **FIXED** — removed the artifact; added a ragged-row best-effort test (no crash). |

Tests: core 491 → **492**, integration 170 → **171** (+pptx), api 641 → **642** (+drift-guard). lint 0; typecheck Done; `run_validation` exit 0.

### Accepted / non-issues

| Finding | Disposition |
|---|---|
| OCR real path only faked (no real tesseract test) | **ACCEPTED + DOCUMENTED** — tesseract.js downloads a wasm + lang model on first use (non-deterministic offline CI); the injected-`recognize` unit tests + best-effort + always-terminate are the V1 proof; real OCR via `/dogfood-run`. Plan + ROADMAP frame OCR as best-effort. |
| dispatch-binding for office/ocr proven via `isSupportedMime` presence + the real office integration + csv real dispatch, not a per-mime binding assertion | **ACCEPTED** — the 422 contract test + the real docx/xlsx/pptx extraction + csv dispatch together prove the bindings; a `MIME_TO_LOADER[mime]===fn` assertion would require leaking the internal map. |
| domain LOW — `office-loader.ts` `as { value: unknown }` cast broader than the typed `ConversionResult<'text'>` | **ACCEPTED** — the defensive `typeof === 'string'` guard stays; cast is harmless. |
| domain LOW — OCR has no per-call timeout (a pathological image could hang the worker) | **ACCEPTED (hardening, deferred)** — best-effort + finally-terminate prevent leaks; a recognition-timeout race is a future hardening (noted). |
| architecture LOW — csv has no injected seam (office/ocr do) | **ACCEPTED** — papaparse is sync/deterministic; no non-determinism to inject around (KISS/YAGNI). |
| xlsx returns flat text (loses sheet structure) | **ACCEPTED (EC-4, documented)** — RAG needs text; structured xlsx is a localized future swap behind the port. |

## Post-absorption gate state (re-run 2026-06-24)

- `pnpm --filter @usetheo/rag test` → **492 passed** (0 type errors)
- `pnpm --filter @usetheo/rag test:integration` → **171 passed / 83 skipped** (real officeparser docx+xlsx+pptx run, not skipped)
- `pnpm --filter @usetheo/rag-api test` → **642 passed + 3 todo**
- `pnpm -r typecheck` → core+api+sdk+mcp **Done**; `pnpm -r lint` → exit 0
- `/deps-audit doc-formats` → **PASS** (0 CVE; `osv-scanner` full lockfile "No issues found")
- `run_validation.py doc-formats` → **exit 0**; `code_quality` PASS (no orphan/dead export — csv lazy-import fixed)
- EC-1/EC-2: the 422 `supported` list derives from `SUPPORTED_MIMES` (no drift) — proven at module + HTTP level.

**Verdict:** READY_TO_MERGE — the 1 HIGH (csv eager optional-dep import) fixed to honor the install-only-what-you-use contract; pptx real-extraction + HTTP drift-guard added; all LOW/INFO absorbed or accepted with rationale. Real extraction proven for docx/xlsx/pptx/csv against committed fixtures; OCR best-effort + worker-terminate verified by inspection + faked-seam tests (real OCR via dogfood). Uploads of 5 new formats now ingest end-to-end behind the existing port, no drift, optional deps lazy + CVE-clean.
