---
slug: ocr-gap-detection
created_at: 2026-07-11
issue: 103
goal: Detect image-only PDFs at ingest and surface an observable ocr_gap signal (document metadata + structured warn) so scanned PDFs are never a silent title-only success, proven by a contract test over the real graphrag image-only fixture
---

# Plan: OCR-gap detection — stop silently ingesting scanned PDFs as title-only (#103)

> **Version 1.0** — Image-only / scanned PDFs (no text layer) are ingested silently as a title-only document (~910 chars) with no signal that extraction effectively failed — a false success that pollutes a collection with an empty-for-retrieval document. The docling-OCR backend that CAN handle them exists but is opt-in (`LOOPKNOWLEDGE_DOCLING_URL` + `hi_res`) and heavy (external 4–11 GB service), and there is no signal when it is off. This plan adds a **dependency-light detection** of image-only PDFs at the direct document-creation ingest boundary and surfaces an **observable `ocr_gap` signal** (persisted `metadata.ocr_gap = true` + a structured warn), so the gap is never silent — plus documents the docling-OCR opt-in as the remediation. Zero new runtime dependencies (reuses `unpdf` page count). Closes #103. Successor to #91 (which fixed the table-precision axis and explicitly left the OCR axis out).

## Goal

> "Enable ingest of image-only (scanned) PDFs on the direct document-creation paths (`POST /v1/documents` multipart + the content/URL path) to surface an observable `ocr_gap` signal (persisted `metadata.ocr_gap = true` + a structured warn) instead of a silent title-only success, measured by a contract test that ingests the real `graphrag` image-only fixture and asserts `metadata.ocr_gap === true` while a text-layer PDF asserts no `ocr_gap`."

## Context

A post-#91 deep-research sweep of the loader subsystem (2 Explore agents + direct reads) confirmed the OCR axis that the M4 tier-1 study (`.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md` § OCR-axis gap, lines 96–101) documented but did not action: the `graphrag` PDF (image-only body) extracts only its title page (910 chars) and is persisted as a `ready` document with no signal. The default `fast` tier skips OCR; `hi_res` without `LOOPKNOWLEDGE_DOCLING_URL` attempts tesseract OCR on *embedded* images (often absent in scans); docling-serve (which OCRs) is opt-in + heavy. The user-visible defect is the **silent false success**, not the absence of the heavy backend. This slice makes the gap observable and documents the escalation — it deliberately does NOT promote the heavy docling backend to default (the M4 study found that unjustified: cost + wrong-problem).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/ingest/ocr-gap.ts` (NEW) | 0 | — | pure image-only-PDF detection helper | — |
| `packages/api/src/server/ingest/ocr-gap.test.ts` (NEW) | 0 | — | detection unit tests | — |
| `packages/api/src/server/handlers/documents.ts` | ~360 | `399400d`-era | `POST /v1/documents` multipart handler; builds `content` + `metadata`, strips caller keys, sets `metadata.ingest_mode` (`:242-260`) | metadata sanitization (strip caller `loaded_chunks`/`ingest_mode`) preserved; fail-soft ingest (never lose a document); per-verb scope + Principal unchanged |
| `packages/api/src/server/handlers/documents-content.ts` | ~200 | `399400d`-era | the content/URL document-creation path; extracts via `fileToChunks`/`fileToText` (`:175,179`) then persists | same metadata + fail-soft invariants |
| `packages/core/src/domain/loaders/pdf-images.ts` | ~150 | M3-era | `extractPdfImages` — imports `unpdf.getDocumentProxy` (page count) | add exported `pdfPageCount(buf)` here (unpdf lives in core, not api); existing `extractPdfImages` unchanged |
| `packages/core/src/domain/loaders/index.ts` | ~40 | — | core loaders barrel (`looprag/loaders`) | re-export `pdfPageCount` so api resolves it via the subpath |
| `packages/core/src/domain/loaders/pdf-images.test.ts` | (exists) | — | pdf-images tests | add `pdfPageCount` unit test |
| `docs/` or `README` ingest section | — | — | ingest documentation | additive doc note on the docling-OCR opt-in |
| `packages/api/tests/contract/documents.contract.test.ts` (or NEW `ocr-gap.contract.test.ts`) | — | — | ingest contract tests | — |

Every file in a `#### Files to edit` block appears here.

### Current callers / dependents

- **Symbol:** `content` + `metadata` construction in `documents.ts` (`:220-260`)
  - Both the `hi_res` (`fileToChunks`, `:227`) and `fast` (`fileToText`, `:231`) branches converge on `content`; `metadata` is built at `:242`, caller keys stripped at `:251-255`, `metadata['ingest_mode']` set at `:260`. The new `ocr_gap` flag is set here (buf + mime + content all in scope).
- **Symbol:** the analogous extraction + persist in `documents-content.ts` (`:175,179`)
  - Same shape; the second (and last) direct document-creation path with `buf` available.
- **Symbol:** `unpdf.getDocumentProxy(...).numPages` — used by `pdf-images.ts:127-129`; reused by the new helper to compute chars-per-page (no new dependency).
- **Not in scope (documented):** connector ingest paths (`s3/box/dropbox/github/microsoft365/confluence/zendesk/web-crawler`-`*.ts`) also call `fileToText`. They are a bulk-sync path; the same detection module is reusable there in a follow-up. This slice fixes + proves the two DIRECT API document-creation paths the issue repros.

### Domain glossary

- **image-only / scanned PDF** — a PDF whose pages are raster images with no extractable text layer; `unpdf.extractText` yields only document metadata (e.g., the title).
- **ocr_gap** — the signal that a PDF's extractable text is far below what its page count implies → the body was not extracted and OCR is required. Surfaced as `metadata.ocr_gap = true` + a structured warn.
- **chars-per-page** — the detection metric: `extractedText.length / numPages`. Below a conservative threshold → `ocr_gap`. Heuristic (documented), threshold env-overridable.
- **docling-OCR opt-in** — the existing escalation: `LOOPKNOWLEDGE_DOCLING_URL` + `ingest_mode=hi_res` routes PDFs to the external docling-serve (OCR-capable), fail-soft to the default path on failure.

### Architecture boundaries affected

- `rules/architecture.md § 3` (cohesion): the detection is a small pure module (`ingest/ocr-gap.ts`) with one responsibility; the handlers call it (composition), keeping business logic out of the HTTP layer.
- `rules/error-handling.md` (fail-soft at ingest): detection NEVER fails the ingest — a page-count parse error degrades to "no ocr_gap flag" + is observable; a scanned PDF is still persisted (never lose a document), just flagged.

## Prior Art & Related Work

- **Internal audit (the evidence source):** `.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md § OCR-axis gap` (lines 96–101) — documents the exact gap + recommends "surface the docling opt-in for `ocr_gap` documents … a separate, demand-gated slice". This plan actions that recommendation.
- **In-repo pattern (page count):** `packages/core/src/domain/loaders/pdf-images.ts:127-129` — the `unpdf.getDocumentProxy(...).numPages` idiom the detection reuses (no new dependency).
- **In-repo pattern (fail-soft ingest observability):** `unpdf-loader.ts:106` + `file-to-text.ts:230` — the `console.error` structured-warn-and-degrade idiom the `ocr_gap` warn mirrors.
- **In-repo pattern (metadata flag at ingest):** `documents.ts:258-260` — `metadata['ingest_mode'] = ingestMode` is the exact shape `metadata['ocr_gap']` follows.
- **Discovery (honest):** external `/discover` SKIPPED — the OCR/docling subsystem is fully in-repo (`docling-loader.ts`, `ocr-loader.ts`, `pdf-images.ts`, the M4 audit). Per `cycle-discover § Do NOT trigger DISCOVER for questions answered by reading your own code`, the deep-research phase was an internal baseline sweep (2 Explore agents + direct reads).
- **Patterns skills:** (none — `ls .claude/skills/*-patterns/` returns no matches).

## Objective

- [ ] Sub-goal 1 — a pure `detectPdfOcrGap` helper computes an image-only signal from `(buf, extractedText)` via chars-per-page, fail-soft (parse error → no gap), threshold env-overridable.
- [ ] Sub-goal 2 — the two direct document-creation handlers set `metadata.ocr_gap = true` + emit a structured warn when a PDF is image-only; a text-layer PDF is unaffected.
- [ ] Sub-goal 3 — a contract test proves the real `graphrag` image-only fixture → `ocr_gap:true` and a text-layer PDF → no `ocr_gap`.
- [ ] Sub-goal 4 — the docling-OCR opt-in escalation is documented as the remediation for `ocr_gap` documents.

## ADRs

### D1 — Detection metric is chars-per-page against a conservative, env-overridable threshold (heuristic, honest)

- **Decision:** `ocr_gap := numPages > 0 AND (extractedText.trim().length / numPages) < THRESHOLD`, `THRESHOLD` default conservative (e.g. 100 chars/page), overridable via `LOOPKNOWLEDGE_OCR_GAP_CHARS_PER_PAGE`.
- **Rationale:** the graphrag case is 910 chars over a multi-page paper (~65 chars/page) — far below any prose PDF (10-Ks are thousands/page). Chars-per-page normalizes for document length (unlike an absolute char threshold). It is a heuristic (a legitimately sparse PDF — e.g. a title-slide deck — could flag), so the threshold is conservative + configurable and the signal is a non-fatal *flag*, never a rejection.
- **Alternatives considered:** (a) absolute char threshold — rejected: a long scanned book and a short scanned form need different absolutes; per-page normalizes. (b) parse the PDF for image XObjects to prove "image-only" — rejected: heavier, unpdf image extraction is unreliable on scans (the very reason the gap exists), and a false negative is worse than a cheap chars-per-page proxy. (c) ML/vision detection — rejected (YAGNI, dependency).
- **Consequences:** a documented heuristic with a tunable knob; false positives are benign (a flag, not a failure); the graphrag fixture pins the true-positive.

### D2 — Signal is fail-soft and additive: a flag + a warn, never a rejection or a lost document

- **Decision:** on `ocr_gap`, set `metadata.ocr_gap = true` and emit a structured `console.error('[ingest] ocr_gap detected …')`; ALWAYS still persist the document with whatever text was extracted. A detection error (page-count parse failure) → no flag + a debug note, ingest proceeds.
- **Rationale:** `rules/error-handling.md` — never lose a document at ingest; the gap is a quality signal, not a validation failure. Rejecting would break callers who knowingly ingest thin PDFs. The flag makes the gap queryable; the warn makes it observable in logs.
- **Alternatives considered:** (a) 422 on ocr_gap — rejected: breaks fail-soft, punishes the caller for a backend limitation. (b) silent flag only (no warn) — rejected: ops needs the log signal too.
- **Consequences:** existing ingest behavior is byte-identical except the additive `ocr_gap` metadata + a warn line; a test asserts a normal PDF gets neither.

### D3 — Scope: the two direct API document-creation paths only; connectors + heavy-docling-default are out

- **Decision:** wire detection at `documents.ts` (multipart) + `documents-content.ts` (content/URL). Do NOT wire the connector paths or promote docling to default in this slice.
- **Rationale:** the issue #103 repro is direct PDF upload; both direct paths have `buf` + `content` in scope and build user-facing metadata. Connectors route through the same `fileToText` and can reuse `detectPdfOcrGap` in a mechanical follow-up. Promoting the heavy docling backend to default was found unjustified by the M4 study (cost + wrong problem) — out of scope by design (YAGNI/KISS).
- **Alternatives considered:** (a) detect inside `fileToChunks` (universal funnel) — rejected for v1: changing the shared extraction return type ripples through 12 callers; the warn-in-funnel is a clean follow-up once the module exists. (b) cover connectors now — deferred: bounded slice; documented follow-up.
- **Consequences:** the issue's defect (direct upload/URL) is fully fixed + proven; connector coverage is an explicit, low-risk follow-up (noted in Unresolved Questions).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Heuristic false-positive: a legitimately sparse PDF flagged `ocr_gap` | Medium | D1 conservative + env-overridable threshold; the flag is additive/non-fatal (never rejects); documented as a heuristic | eng |
| `unpdf.getDocumentProxy` fails on a malformed PDF → detection throws | Medium | D2 fail-soft: catch → no flag, ingest proceeds; a unit test asserts a throwing page-count degrades to no-gap | eng |
| Connector-ingested scanned PDFs still silent (out of scope) | Low | D3: documented follow-up; the reusable module makes it mechanical; the issue's direct-upload repro is fully covered | eng |
| Double PDF parse (page count is a second unpdf pass after extraction) | Low | one extra `getDocumentProxy` (~ms) only for `mime==application/pdf`; negligible vs the extraction itself | eng |

## Unresolved Questions

- Q1 — **Uncovered ingest paths (disclosed follow-ups, tracked in a successor issue):** (a) `POST /v1/documents/url` defers extraction to the worker (no synchronous `buf` at the handler), so `detectPdfOcrGap` structurally cannot run there — a scanned PDF ingested via URL is still an unflagged gap; (b) connector ingest paths (`s3/box/dropbox/github/microsoft365/confluence/zendesk/web-crawler`) share `fileToText` and are also uncovered. Both are out of scope here per D3 (the issue #103 repro is direct multipart upload + re-ingest, both covered). The reusable `detectPdfOcrGap` module + a worker-side detection make the follow-up mechanical — the honest place is likely the `fileToChunks` funnel (universal observability) OR a worker-stage check. NOTE: `ocr_gap` is nonetheless stripped as server-authoritative on the raw/url create + PATCH paths (review HIGH#1 fix), so it can never be spoofed even where detection does not yet run.
- Q2 — Threshold default value: 100 chars/page is a first estimate from the graphrag (~65) vs text-layer (thousands) gap. (Assumption: 100 is conservative; env-overridable per D1; the fixture test pins the true-positive so the exact default is safe to tune later.)

## Dependency Graph

```
Phase 0 (pure detection helper + unit tests) ──▶ Phase 1 (wire the 2 direct handlers: metadata flag + warn)
                                                        │
                                                        ▼
                                                  Phase 2 (contract proof over real graphrag fixture + docs)
                                                        ▼
                                                Final Phase (integration validation)
```

Phase 0 → 1 → 2 sequential. Phase 1 depends on 0 (the helper); Phase 2 depends on 0+1 (wired end-to-end).

---

## Phase 0: Pure image-only-PDF detection helper

**Objective:** a dependency-light, fail-soft function decides `ocr_gap` from `(buf, extractedText)` for PDFs.

### T0.1 — `detectPdfOcrGap` + `pdfPageCount`

#### Objective
Add `packages/api/src/server/ingest/ocr-gap.ts` exporting `pdfPageCount(buf): Promise<number>` (via `unpdf.getDocumentProxy`) and `detectPdfOcrGap({ mime, buf, text, pageCount?, threshold? }): Promise<boolean>` — true when `mime` is PDF, `pageCount > 0`, and `text.trim().length / pageCount < threshold`; fail-soft (any error → false).

#### Why this step (action + reasoning)
1. **What:** a pure, injectable detection function + a page-count helper.
2. **Why now:** D1/D2 — the load-bearing logic must be isolated + unit-tested before wiring; keeping it pure (page count injectable) makes the handlers' contract tests deterministic without a real PDF parse.

#### Evidence
`pdf-images.ts:114-129` — the `unpdf.getDocumentProxy(...).numPages` idiom to reuse. `.claude/knowledge-base/audits/m4-tier1-geometry-ceiling-2026-07-10.md` line 29 — graphrag 910 chars (image-only) vs text-layer PDFs at 12K–1.2M chars.

#### Files to edit
```
packages/core/src/domain/loaders/pdf-images.ts — add exported pdfPageCount(buf) (unpdf lives in core)
packages/core/src/domain/loaders/index.ts — re-export pdfPageCount
packages/core/src/domain/loaders/pdf-images.test.ts — pdfPageCount unit test
packages/api/src/server/ingest/ocr-gap.ts (NEW) — detectPdfOcrGap (mime + threshold + fail-soft)
packages/api/src/server/ingest/ocr-gap.test.ts (NEW) — RED tests
```

#### Deep file dependency analysis
- `pdfPageCount` lives in core (`pdf-images.ts` already lazy-imports `unpdf.getDocumentProxy`; `unpdf` is a core-only dependency), exported via `looprag/loaders`. `detectPdfOcrGap` (api) imports it. `detectPdfOcrGap` accepts an optional injected `pageCount` (test seam) so unit tests never parse a real PDF; the default computes it via `pdfPageCount`. Threshold reads `LOOPKNOWLEDGE_OCR_GAP_CHARS_PER_PAGE` (default 100) — invalid/absent → default.

#### Deep Dives
- `detectPdfOcrGap`: non-PDF mime → false; `pageCount <= 0` → false; `text.trim().length / pageCount < threshold` → true. Wrapped in try/catch → false on any error (fail-soft, D2).

#### Tasks
1. Implement `pdfPageCount` + `detectPdfOcrGap` with the env threshold.

#### TDD
```
RED:  test_image_only_pdf_flagged() — detectPdfOcrGap({mime:'application/pdf', text:'Title', pageCount:14}) === true (65 chars/page < 100... 5/14 < 100)
RED:  test_text_layer_pdf_not_flagged() — detectPdfOcrGap({mime:'application/pdf', text:'x'.repeat(50000), pageCount:10}) === false
RED:  test_non_pdf_never_flagged() — detectPdfOcrGap({mime:'text/plain', text:'', pageCount:5}) === false
RED:  test_zero_pages_not_flagged() — pageCount 0 → false (no divide-by-zero)
RED:  test_pagecount_error_is_failsoft() — a pageCount provider that throws → detectPdfOcrGap resolves false (never throws)
RED:  test_threshold_env_override() — LOOPKNOWLEDGE_OCR_GAP_CHARS_PER_PAGE lowered → a previously-flagged doc is not flagged
GREEN: implement helper
REFACTOR: None expected
VERIFY: pnpm --filter looprag-api test -- ocr-gap
```

#### Concurrency tests

(none — single-threaded). Pure function over its inputs; no shared mutable state.

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] `ocr-gap.test.ts` asserts: image-only → true, text-layer → false, non-PDF → false, zero-pages → false, page-count-throws → false (fail-soft), env-threshold override changes the verdict
- [ ] Pass: coverage ≥ 90% on changed files; lint exits 0; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter looprag-api test -- ocr-gap` green; `pnpm --filter looprag-api typecheck` exits 0; `CHANGELOG.md [Unreleased]` has the ocr-gap entry

---

## Phase 1: Wire the two direct document-creation handlers

**Objective:** a scanned PDF ingested via `POST /v1/documents` (multipart) or the content/URL path gets `metadata.ocr_gap = true` + a structured warn; a text-layer PDF is unaffected.

### T1.1 — `documents.ts` + `documents-content.ts` set `metadata.ocr_gap` + warn

#### Objective
After `content` is produced (both paths), call `detectPdfOcrGap({mime, buf, text: content})`; when true, set `metadata['ocr_gap'] = true` and emit a structured warn. Preserve the existing metadata sanitization + fail-soft ingest.

#### Why this step
1. **What:** wire the helper into the two direct ingest boundaries.
2. **Why now:** T0.1 produced the pure signal; D3 scopes the wiring to these two paths (buf + content in scope; user-facing metadata built here). This is the first production caller of `detectPdfOcrGap`.

#### Evidence
`documents.ts:242-260` (metadata build + `metadata['ingest_mode']` set — the exact shape `ocr_gap` follows; caller-key strip at `:251-255` must also strip a caller-supplied `ocr_gap`). `documents-content.ts:175,179` (the second extraction path).

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — set metadata.ocr_gap + warn; strip caller-supplied ocr_gap
packages/api/src/server/handlers/documents-content.ts — same
packages/api/src/server/handlers/documents-ocr-gap.test.ts (NEW) — RED: handler-level metadata flag (with injected/stub page count)
```

#### Deep file dependency analysis
- Both handlers already have `buf`, `mime`, and `content` in scope before building `metadata`. Add the detection call + flag before persistence. Strip any caller-supplied `metadata['ocr_gap']` (`:251-255` pattern) so the flag is server-authoritative (never client-set). The warn mirrors the `console.error` idiom already used in ingest.

#### Deep Dives
- `const ocrGap = await detectPdfOcrGap({ mime, buf, text: content }); delete metadata['ocr_gap']; if (ocrGap) { metadata['ocr_gap'] = true; console.error(\`[ingest] ocr_gap detected (\${file.name}): image-only PDF — enable docling-OCR (LOOPKNOWLEDGE_DOCLING_URL + ingest_mode=hi_res) to extract the body\`); }`

#### Tasks
1. Wire detection + flag + warn in both handlers.
2. Ensure caller-supplied `ocr_gap` is stripped.

#### TDD
```
RED:  test_scanned_pdf_sets_ocr_gap_metadata() — handler with an injected image-only detection (stub pageCount low) → persisted document metadata has ocr_gap:true
RED:  test_text_pdf_has_no_ocr_gap() — a text-layer PDF → metadata has no ocr_gap
RED:  test_caller_supplied_ocr_gap_is_stripped() — client sends metadata {ocr_gap:true} on a normal doc → stripped (server-authoritative, absent)
GREEN: wire both handlers
REFACTOR: None expected
VERIFY: pnpm --filter looprag-api test -- documents-ocr-gap
```

#### Concurrency tests

(none — single-threaded). Per-request handler; no shared mutable state across requests.

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] a handler test asserts an image-only PDF → persisted `metadata.ocr_gap === true` + the warn fired; a text-layer PDF → no `ocr_gap`
- [ ] a test asserts a caller-supplied `metadata.ocr_gap` is stripped (server-authoritative)
- [ ] Pass: coverage ≥ 90% on changed files; lint exits 0; both files ≤ 500 lines

#### DoD
- [ ] `pnpm --filter looprag-api test -- documents-ocr-gap` green; `pnpm --filter looprag-api typecheck` exits 0; `CHANGELOG.md [Unreleased]` updated

---

## Phase 2: Prove over the real image-only fixture + document the escalation

**Objective:** the real `graphrag` image-only PDF → `ocr_gap:true` end-to-end through the ingest handler; a text-layer PDF → no gap; the docling-OCR opt-in is documented.

### T2.1 — Contract test over `graphrag` fixture + docling-OCR opt-in docs

#### Objective
Add a contract test that POSTs the in-repo `graphrag` image-only PDF fixture through the real ingest handler and asserts `metadata.ocr_gap === true`, plus a text-layer PDF asserting no gap; document the docling-OCR opt-in remediation.

#### Why this step
1. **What:** the end-to-end proof (Goal metric) + the "documentar" half of the user's intent.
2. **Why now:** last; depends on Phase 0 (helper) + Phase 1 (wiring). Real-fixture proof over the actual defect PDF is the "eat your own cooking" gate.

#### Evidence
`packages/core/eval/fixtures/pdf-corpus/` (the `graphrag` image-only PDF used by `pdf-ceiling-probe.ts`; `hard-manifest.json`). `documents.contract.test.ts` — the ingest contract harness to mirror.

#### Files to edit
```
packages/api/tests/contract/ocr-gap.contract.test.ts (NEW) — real fixture ingest → metadata.ocr_gap
docs/ (or README ingest section) — document the docling-OCR opt-in escalation for ocr_gap documents
```

#### Deep file dependency analysis
- The contract test loads the `graphrag` fixture (image-only, the true defect PDF), POSTs it to the ingest handler with real extraction (no docling), and asserts the persisted document's `metadata.ocr_gap === true`. A text-layer fixture (e.g. `irs_1040` or a small text PDF) asserts no `ocr_gap`. This proves the real detection over the real PDF — not a stub.

#### Deep Dives
- Locate the fixture path via `hard-manifest.json`; if the fixture is not reachable from the api package test, copy a minimal image-only PDF into `packages/api/tests/fixtures/` (documented). Assert `ocr_gap` on it and absence on a text PDF.

#### Pseudo-code / Signatures
```pseudocode
buf = read graphrag image-only fixture
res = POST /v1/documents (multipart: file=buf, collection_id) -> 200
doc = GET /v1/documents/{id}  -> assert doc.metadata.ocr_gap === true
buf2 = read text-layer fixture
res2 = POST /v1/documents (file=buf2) -> assert doc2.metadata.ocr_gap is absent/false
```

#### Tasks
1. Write the contract test over the real fixtures.
2. Document the docling-OCR opt-in escalation.

#### TDD
```
RED:  test_graphrag_image_only_pdf_flags_ocr_gap() — real fixture → metadata.ocr_gap === true (fails before Phase 0/1)
RED:  test_text_layer_pdf_no_ocr_gap() — text PDF → no ocr_gap
GREEN: with Phases 0-1 wired → both pass
REFACTOR: None expected
VERIFY: pnpm --filter looprag-api test:integration -- ocr-gap   (or the contract runner)
```

#### Concurrency tests

(none — single-threaded). Sequential contract ingests.

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] a contract test ingests the real `graphrag` image-only fixture and asserts `metadata.ocr_gap === true`; a text-layer PDF asserts no `ocr_gap`
- [ ] the docling-OCR opt-in escalation (`LOOPKNOWLEDGE_DOCLING_URL` + `ingest_mode=hi_res`) is documented as the remediation for `ocr_gap` documents
- [ ] Pass: lint exits 0

#### DoD
- [ ] the contract test is green; `CHANGELOG.md [Unreleased]` updated; docs note added

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | image-only PDFs undetected (silent title-only) | T0.1 | pure `detectPdfOcrGap` (chars-per-page, fail-soft) |
| 2 | no observable signal on the two direct ingest paths | T1.1 | `metadata.ocr_gap = true` + structured warn in both handlers |
| 3 | caller could spoof the flag | T1.1 | server strips caller-supplied `ocr_gap` (authoritative) |
| 4 | detection must never fail ingest | T0.1 (D2) | fail-soft (page-count error → no flag, document still persisted) |
| 5 | heuristic false-positive risk | T0.1 (D1) | conservative env-overridable threshold + additive non-fatal flag |
| 6 | no proof over a real scanned PDF | T2.1 | contract test over the real `graphrag` image-only fixture |
| 7 | remediation undocumented | T2.1 | docling-OCR opt-in documented for `ocr_gap` docs |

**Coverage: 7/7 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] Backward compatibility preserved — ingest behavior byte-identical except the additive `ocr_gap` metadata + a warn; normal PDFs unaffected (asserted)
- [ ] Plan-specific: a contract test over the real `graphrag` image-only fixture asserts `metadata.ocr_gap === true`
- [ ] Runtime-metric proof — the structured `[ingest] ocr_gap detected` warn is the observable signal a scanned PDF fires at ingest
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `unpdf getDocumentProxy` (PDF parse) | malformed PDF → page-count throws | inject a `pageCount` provider that throws | fail-soft: `detectPdfOcrGap` resolves false, ingest proceeds, no flag (never a 500) |
| ingest extraction (unpdf) | image-only PDF → near-empty text | real `graphrag` fixture through the handler | `metadata.ocr_gap = true` + warn; document still persisted with the title text (never lost) |
| caller input | client spoofs `metadata.ocr_gap` | POST with `metadata:{ocr_gap:true}` on a normal PDF | stripped server-side; flag absent (server-authoritative) |

## Final Phase: Integration Validation (MANDATORY)

Runs after all phases. NOT done until:

- [ ] `pnpm -r test` + `pnpm -r typecheck` + `pnpm -r lint` all green
- [ ] the `ocr-gap` contract test over the real `graphrag` fixture is green (`metadata.ocr_gap === true`); a text PDF asserts no gap
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}
- [ ] `/review` = READY_TO_MERGE
