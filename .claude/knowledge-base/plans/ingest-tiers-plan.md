---
slug: ingest-tiers
milestone_id: M4
created_at: 2026-07-10
goal: Route a per-document ingest_mode (fast|hi_res, default fast) so fast yields text-only chunks and hi_res yields M3 table/image chunks for the same office/pdf document, proven by a real-Postgres integration test showing the chunk-type delta, with the default-fast path regression-free.
---

# Plan — Fast vs Hi-res ingest tiers (ROADMAP-v2 M4)

## Goal

Make an office/pdf document ingested with `ingest_mode='fast'` (the default) produce **text-only**
chunks (no `content_type='table'`/`'image'`, no OCR cost), and the SAME document ingested with
`ingest_mode='hi_res'` produce the M3 text + table + image chunks — accepted on every ingest
surface + SDK + OpenAPI, **proven by a real-Postgres integration test** asserting the fast-vs-hi_res
chunk-type delta on one document, while audio/video ingest is unaffected by the tier. Single
observable metric: the M4 integration test asserting `fast` → no table/image rows AND `hi_res` →
table+image rows for the same fixture, plus the existing suite green.

## Context

M4 is the final ROADMAP-v2 milestone. It packages the M1–M3 heavy paths behind a caller-facing
`ingest_mode` knob (Ragie's Fast vs Hi-res differentiator). This plan consumes the M4 discovery
blueprint (`knowledge-base/discoveries/blueprints/ingest-tiers-blueprint.md`, verdict SHIPPABLE)
which established: (1) the tier reuses the existing `TextualModeSchema` + M3's `fileToText`/
`fileToChunks` — zero new extraction code; (2) default `fast` (flips M3's current always-hi-res for
office/pdf to opt-in); (3) **AV is orthogonal** — `fast` does NOT disable audio/video (r2r/Ragie
consensus); (4) the worker needs no mode field — `metadata.loaded_chunks` presence already encodes
the tier; (5) lean metering via a persisted per-document `ingest_mode`. Critically, for `fast` to
have the DoD's "unchanged latency", the office/pdf loaders need a **text-only** path that skips the
image OCR — `fileToText` currently still pays the M3 OCR cost.

## Baseline Context

### Files that will be touched

| File | LoC (sha b99d421) | Role today | M4 change |
|---|---|---|---|
| `packages/core/src/domain/loaders/office-loader.ts` | 165 | walks AST → text + table + image chunks (always hi-res) | add `textOnly` option: skip attachments OCR; fold tables into text |
| `packages/core/src/domain/loaders/unpdf-loader.ts` | 97 | text pages + embedded-image OCR (always) | add `textOnly` option: skip `extractImages` |
| `packages/api/src/server/ingest/file-to-text.ts` | 217 | `fileToText` (flatten) / `fileToChunks` (structured) / `isHiResMime` | thread `textOnly` into the loaders; `fileToText` = text-only |
| `packages/api/src/server/handlers/documents.ts` | 789 (pre-existing >500, #83) | `ALLOWED_MODES={fast}`; parseMultipartUpload always hi-res | unlock `hi_res`; parse+route `ingest_mode`; persist `metadata.ingest_mode` |
| `packages/api/src/server/handlers/documents-content.ts` | 221 | PUT /file + PUT raw/url re-ingest | mirror the mode gate + persist |
| `packages/api/src/server/handlers/documents.routes.ts` | 82 | OpenAPI request schemas | add `mode` to multipart + PUT |
| `packages/api/src/server/connectors/connector-sync.ts` | 242 | connector ingest via resolveIngest | persist `ingest_mode: 'fast'` (default) |
| `packages/sdk/src/resources/documents.ts` | 60 | SDK ingest methods | document `ingest_mode` form field on createFromFile |

### Current callers / dependents

- `createOfficeLoader` / `createUnpdfLoader` — registered in `MIME_TO_LOADER` (`file-to-text.ts`); also used directly by the M3 e2e. The new `textOnly` option defaults to **off** (full hi-res) so the M3 direct-pipeline callers + the existing office/unpdf tests are unchanged.
- `fileToText` / `fileToChunks` — called by `parseMultipartUpload` (`documents.ts`) + PUT /file (`documents-content.ts`). The mode gate lives at these call sites.
- `parseMultipartUpload` — the single file-upload routing point; `mimeToContentType` + `isHiResMime` already there from M3.
- The worker (`worker-stage-executor.ts`) — reads `metadata.loaded_chunks`; **no change** (fast omits it → txt loader; hi_res persists it → replay loader).
- `resolveIngest` — the shared ingest path for raw/url/connectors; carries `CreateDocumentInput.metadata` where `ingest_mode` is persisted.

### Domain glossary

- **ingest_mode** — the per-document tier: `fast` (text-only, default) | `hi_res` (M3 tables/images). A value of `TextualModeSchema` (`packages/core/src/contract/document/mode.ts`).
- **textOnly (loader option)** — skips the expensive hi-res work (attachment OCR, PDF image extraction) so `fast` matches the pre-M3 latency; tables fold into plain text.
- **loaded_chunks** — the M3 metadata sidecar (structured chunks JSON) the worker replays; produced only in `hi_res`, so its presence IS the tier signal.
- **isHiResMime** — office/pdf MIMEs whose loader can produce tables/images (`file-to-text.ts`).

### Architecture boundaries affected

- Changes span the `domain/loaders` layer (core — the `textOnly` option) and the `interface`/HTTP
  layer (api — mode parsing/routing/persistence). No new DIP boundary; the mode is a plain routing
  flag over existing seams. The worker + pipeline are untouched (the `loaded_chunks` gate from M3
  already encodes the tier). `content_type` sink (M0) unchanged. DIP preserved: the loader
  `textOnly` option is a pure behavior flag, no new dependency.

## Prior Art & Related Work

- Internal blueprint: `knowledge-base/discoveries/blueprints/ingest-tiers-blueprint.md` (SHIPPABLE).
- Reference `r2r` (`py/core/base/providers/ingestion.py` `get_default`) — per-mode config mapping.
- Reference `r2r` (`py/core/parsers/media/audio_parser.py`) — AV has no strategy tier (orthogonal).
- Competitive `knowledge-base/competitive/ragie-analysis-2026-07-03.md` — Fast (text, 20× faster) vs Hi-res (text+tables+images).
- Internal precedent: M2 `VideoModeSchema` (a per-document mode param), M3 `fileToChunks`/`isHiResMime`/replay-loader (the two tier behaviors already exist).

## ADRs

### D1 — `ingest_mode` gates document hi-res via a loader `textOnly` option (reuse, don't rebuild)
`fast` → loaders run `textOnly` (office skips attachment OCR + folds tables to text; pdf skips
image extraction) so latency matches the pre-M3 path. `hi_res` → the full M3 extraction. No new
extraction code — a behavior flag on the existing loaders.
**Alternatives rejected:** (a) `fast` = run full hi-res then flatten (`fileToText` today) — pays the
OCR cost, violates "unchanged latency"; (b) a separate light office loader — redundant with the
existing loader + a new module to maintain.

### D2 — Default `fast`; `ALLOWED_MODES = {fast, hi_res}` (`agentic_ocr` stays rejected)
Default `fast` per the DoD (cheap/low-latency; preserves the pre-M3 office/pdf default). Unlock
`hi_res`. **Alternatives rejected:** (a) default `hi_res` (r2r's choice) — makes every office
upload pay OCR by default; (b) keep only `fast` — defeats the milestone.

### D3 — AV is orthogonal: the tier does NOT disable audio/video
Audio/video ingest is unchanged by `ingest_mode` (transcription/frames run in both tiers; the M2
`video_mode` governs AV tracks). Per r2r/Ragie consensus.
**Alternative rejected:** `fast` disables AV → an audio upload in fast produces nothing (useless).

### D4 — Persist `metadata.ingest_mode` on every surface; worker reads no mode
Every ingest surface persists the resolved mode for auditability/metering. The worker is unchanged —
`fast` omits `loaded_chunks` (→ txt loader); `hi_res` persists it (→ replay loader).
**Alternative rejected:** a worker mode branch — redundant with the `loaded_chunks` gate.

### D5 — Lean metering: persisted per-document mode (no new analytics table)
"Measurable tier" is satisfied by the persisted `ingest_mode` + the existing `chunk_count` + the
integration-test delta. **Alternative rejected:** a full `ingest_events` table + billing pipeline —
YAGNI for this milestone (documented followup).

## Dependencies

| Dependency | Version | Status | Rule-9 justification |
|---|---|---|---|
| `zod` | (declared) | already declared | `TextualModeSchema` validation — reused |
| (none new) | — | — | the tier is a routing flag over M1–M3; no runtime/dev dep added |

**Zero new dependencies.** `/deps-audit` must confirm the empty manifest diff.

## Phase 1 — Loader text-only path (fast tier foundation)

### T1.1 — `textOnly` option on the office + pdf loaders

#### Why this step
`fast` must skip the M3 OCR/image work to match the pre-M3 latency (DoD "unchanged latency"). The
loaders are the only place that cost lives, so the tier's cheap path is a loader behavior flag. Doing
it first gives Phase 2's handler a genuine fast path to route to. Reasoning: per blueprint D1, reuse
the existing loaders with a flag rather than a parallel light loader (Rule 9 / YAGNI).

#### TDD
- RED: `office-loader.test.ts` — `test_office_loader_text_only_skips_images_and_tables`: inject a
  fixture AST with a 2×2 table + an attachment image + a stub `recognize`; with `textOnly: true`,
  assert NO chunk has `contentType==='image'` or `'table'`, the table's cell text appears in a text
  chunk, and `recognize` is NEVER called (OCR skipped).
- RED: `office-loader.test.ts` — `test_office_loader_hi_res_default_unchanged`: without `textOnly`,
  the existing M3 behavior holds (table + image chunks) — backward-compat guard.
- RED: `unpdf-loader.test.ts` — `test_pdf_loader_text_only_skips_images`: with `textOnly: true`, an
  injected `extractImages` seam is NEVER called and output is text-only.
- GREEN: add `textOnly?: boolean` to `OfficeLoaderOptions` + `UnpdfLoaderOptions`. Office: when
  `textOnly`, fold table grids into the text buffer (via a `gridToText` helper) and skip the
  `attachments` loop. PDF: when `textOnly`, skip `extractImages`.
- REFACTOR: `gridToText(grid)` in `office-table.ts` (cell join); keep files < 500 LoC.

#### Concurrency tests
(none — single-threaded) — async generators, no shared state.

#### Files to edit
- `packages/core/src/domain/loaders/office-loader.ts` (MODIFY)
- `packages/core/src/domain/loaders/office-table.ts` (MODIFY — add `gridToText`)
- `packages/core/src/domain/loaders/unpdf-loader.ts` (MODIFY)
- `packages/core/src/domain/loaders/office-loader.test.ts` (MODIFY — 2 tests)
- `packages/core/src/domain/loaders/pdf-images.test.ts` OR `tests/integration/loaders/unpdf-loader.test.ts` (MODIFY — 1 test)

#### Deep file dependency analysis
`textOnly` defaults to `false` (off), so `createOfficeLoader()`/`createUnpdfLoader()` with no opts
keep the M3 hi-res behavior — the M3 direct-pipeline e2e + all existing loader tests are unchanged.
The flag only affects callers that opt in (the fast path in Phase 2).

#### Acceptance criteria
- `test_office_loader_text_only_skips_images_and_tables` asserts zero `content_type` in {'table','image'}, table text present, and `recognize` uncalled.
- `test_office_loader_hi_res_default_unchanged` asserts the M3 table+image chunks still emit by default.
- `test_pdf_loader_text_only_skips_images` asserts the `extractImages` seam is uncalled and output is text-only.
- `pnpm --filter @usetheo/rag run test` green; no touched file > 500 LoC.

#### DoD
- `pnpm --filter @usetheo/rag run test -- office-loader.test.ts unpdf-loader.test.ts` green.
- Typecheck + core lint clean.

## Phase 2 — Mode routing at the file-upload surface

### T2.1 — Unlock `hi_res`; parse + route `ingest_mode`; persist it

#### Why this step
The multipart upload is where the tier bites (office/pdf). Unlock `hi_res`, parse the form field,
route `fast`→text-only vs `hi_res`→structured, and persist the resolved mode. Reasoning: per
blueprint Corner 3 + D2/D4, this is the single routing point; the worker is unchanged.

#### TDD
- RED: `documents-upload.contract.test.ts` — `test_upload_hi_res_now_accepted`: a multipart upload
  with `ingest_mode=hi_res` on a docx is NOT rejected (no 422 `mode_not_supported`).
- RED: `test_upload_invalid_mode_422`: `ingest_mode=bogus` → 422 `invalid_ingest_mode`.
- RED: `file-to-text.test.ts` — `test_fileToText_is_text_only_for_office`: `fileToText` on an office
  MIME (via a stub loaderMap asserting the loader got `textOnly`) yields no structured chunk.
- RED (EC-1): `test_upload_hi_res_on_non_hires_mime_degrades`: `ingest_mode=hi_res` on a
  `text/plain` upload is NOT 422 and ingests normally (the gate is `hi_res && isHiResMime`).
- RED (EC-2): `resolveIngestMode` unit — a non-string / unknown / object value returns `null`
  (→ 422 when present); `undefined` returns the default `fast`.
- GREEN: `ALLOWED_MODES = new Set(['fast','hi_res'])`. In `parseMultipartUpload`: parse
  `body['ingest_mode']` (default `fast`, validate via a small set); route
  `mode==='hi_res' && isHiResMime(mime)` → `fileToChunks` (+ `loaded_chunks`); else `fileToText`
  (text-only). Thread `textOnly` into `fileToChunks`/`fileToText` → the loaders. Persist
  `metadata.ingest_mode = mode`.
- REFACTOR: extract a `resolveIngestMode(raw): IngestMode | null` helper (shared by all surfaces).

#### Concurrency tests
(none — single-threaded) — request-scoped handler.

#### Files to edit
- `packages/api/src/server/handlers/documents.ts` (MODIFY — `ALLOWED_MODES`, parseMultipartUpload, persist)
- `packages/api/src/server/ingest/file-to-text.ts` (MODIFY — thread `textOnly` into fileToChunks/fileToText)
- `packages/api/src/server/ingest/file-to-text.test.ts` (MODIFY)
- `packages/api/tests/contract/documents-upload.contract.test.ts` (MODIFY — 2 tests)

#### Deep file dependency analysis
`documents.ts` is already 789 LoC (pre-existing >500, issue #83) — M4 adds ~15 lines + extracts the
`resolveIngestMode` helper (net-neutral). The raw/url paths already parse `mode`; only the persist
+ `ALLOWED_MODES` change there.

#### Acceptance criteria
- `test_upload_hi_res_now_accepted` asserts a docx upload with `ingest_mode=hi_res` is not 422.
- `test_upload_invalid_mode_422` asserts a bogus mode → 422.
- `test_fileToText_is_text_only_for_office` asserts `fileToText` passes `textOnly` to the office loader (no structured chunks).
- api contract suite green; no NEW file exceeds 500 LoC.

#### DoD
- `pnpm --filter @usetheo/rag-api run test -- documents-upload.contract.test.ts file-to-text.test.ts` green.
- Typecheck + api lint clean.

## Phase 3 — Remaining surfaces (raw/url/PUT/connectors) + SDK + OpenAPI

### T3.1 — Persist mode on raw/url/PUT/connectors; SDK + OpenAPI

#### Why this step
The DoD requires the tier on ALL ingest surfaces + SDK + OpenAPI. Raw/url already parse mode (just
persist + unlock); PUT /file mirrors the multipart gate; connectors default `fast`. Reasoning: per
blueprint Recommendation 4, uniform acceptance across surfaces.

#### TDD
- RED: `documents.contract.test.ts` — `test_raw_hi_res_accepted_and_persisted`: POST /raw with
  `mode=hi_res` is accepted (not 422) and the created document's `metadata.ingest_mode==='hi_res'`.
- RED: `test_raw_defaults_fast`: POST /raw with no mode → `metadata.ingest_mode==='fast'`.
- RED: `documents-content.contract.test.ts` — `test_put_file_hi_res_routes_structured`: PUT /file
  with `ingest_mode=hi_res` on a docx re-ingests structured (loaded_chunks present).
- RED: `connector-sync.test.ts` — `test_connector_ingest_defaults_fast`: a synced doc carries
  `metadata.ingest_mode==='fast'`.
- GREEN: raw/url/PUT persist `metadata.ingest_mode` (using `resolveIngestMode`); connector-sync sets
  `ingest_mode: 'fast'`. Add `mode`/`ingest_mode` to the OpenAPI multipart + PUT schemas
  (`documents.routes.ts`) and document the SDK `createFromFile` form field.
- REFACTOR: reuse `resolveIngestMode`; keep files < 500 LoC.

#### Concurrency tests
(none — single-threaded).

#### Files to edit
- `packages/api/src/server/handlers/documents.ts` (MODIFY — raw/url persist)
- `packages/api/src/server/handlers/documents-content.ts` (MODIFY — PUT gate + persist)
- `packages/api/src/server/handlers/documents.routes.ts` (MODIFY — OpenAPI mode fields)
- `packages/api/src/server/connectors/connector-sync.ts` (MODIFY — default fast)
- `packages/sdk/src/resources/documents.ts` (MODIFY — document the form field)
- test files for each (MODIFY/NEW)

#### Deep file dependency analysis
Raw/url/connector go through `resolveIngest` (`CreateDocumentInput.metadata`) — `ingest_mode` rides
there. PUT /file mirrors `parseMultipartUpload`. The SDK already sends `mode` on raw/url (contract
already has it); only the multipart form field is documented.

#### Acceptance criteria
- Raw `mode=hi_res` accepted + persisted; raw default → `fast` persisted.
- PUT /file `hi_res` re-ingests structured; connector doc defaults `fast`.
- OpenAPI multipart + PUT declare the mode field.

#### DoD
- Per-surface contract tests green; typecheck + lint clean.

## Phase 4 — Integration validation (real Postgres e2e)

### T4.1 — Same document, fast vs hi_res → chunk-type delta; default fast unchanged

#### Why this step
The "eat your own cooking" gate — proves the tier routes end-to-end on real Postgres and the delta
is measurable (the DoD's headline). Reasoning: mirrors the M3 e2e precedent.

#### TDD
- RED: `packages/core/tests/integration/retrievers/ingest-tiers.integration.test.ts` — ingest the
  SAME fixture Office document twice: once via the text-only (fast) loader path, once via the
  hi-res (structured) path. Assert (a) `fast` doc → only `content_type='text'` rows (no table/image);
  (b) `hi_res` doc → `content_type` includes 'table' AND 'image'; (c) the hi_res doc has MORE chunks
  than the fast doc (measurable delta).
- GREEN: wire with the real pipeline (real PG :5433, stub embedder, fixture AST). The fast path uses
  `createOfficeLoader({ textOnly: true, ... })`; hi_res uses the M3 full loader.
- REFACTOR: header documents that the tier is exercised at the loader level (the HTTP routing is
  covered by the Phase 2/3 contract tests).

#### Concurrency tests
(none — single-threaded) — sequential ingest.

#### Files to edit
- `packages/core/tests/integration/retrievers/ingest-tiers.integration.test.ts` (NEW)
- `CHANGELOG.md` (MODIFY — M4 entry)

#### Deep file dependency analysis
Reuses the M3 e2e helpers (`_helpers/db.ts`, `factories.ts`, `stub-embedder.ts`). Proves the loader
`textOnly` flag + the chunker produce the tiered output end-to-end.

#### Acceptance criteria
- `fast` doc raw SELECT → only `'text'` rows.
- `hi_res` doc raw SELECT → `'table'` AND `'image'` rows.
- `hi_res` chunk count > `fast` chunk count (the measurable delta).

#### DoD
- `pnpm --filter @usetheo/rag run test:integration -- ingest-tiers.integration.test.ts` green.
- CHANGELOG updated.

## Coverage Matrix

| DoD / requirement | Task |
|---|---|
| `ingest_mode` (fast|hi_res, default fast) on all surfaces + SDK + OpenAPI | T2.1 (multipart) + T3.1 (raw/url/PUT/connectors/SDK/OpenAPI) |
| Resolved into the pipeline (routes light vs heavy) | T1.1 (loader textOnly) + T2.1 (routing) |
| `fast` = M8 text-only (unchanged latency) | T1.1 (skip OCR) + T4.1 (fast → text-only) |
| `hi_res` = M3 (+ M1/M2 for AV) — no cross-regression | T2.1 (hi_res → structured) + D3 (AV orthogonal) + T4.1 |
| Metering distinguishes tiers | D5 — persist `metadata.ingest_mode` (T2.1/T3.1) |
| Integration test: same doc fast vs hi_res delta; default fast unchanged | T4.1 |
| CHANGELOG; /review = READY_TO_MERGE | T4.1 + cycle |

## Failure scenarios

External I/O touched: office/pdf loaders (parse), tesseract OCR (hi_res only).

- **Invalid `ingest_mode` value** → `422 invalid_ingest_mode` at the boundary (typed, before any
  loader runs). Test: T2.1 negative case (`ingest_mode=bogus`).
- **`hi_res` on a non-hi-res MIME** (txt/csv/image/audio/video) → degrades to the normal path, never
  an error (Ragie fallback parity). Test: a contract case that `hi_res` on text/plain still ingests.
- **office/pdf parse failure** (corrupt file) in either mode → `LoaderError` → `422 file_parse_error`
  (unchanged from M3, typed). Covered by the existing loader negative tests.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Default flip to `fast` changes M3's current always-hi-res office/pdf behavior | HIGH | Documented in CHANGELOG as a deliberate tier default; `hi_res` restores M3 output; the M3 e2e (direct-pipeline) is unchanged (loader default stays hi-res) | implementer |
| `textOnly` loader path could diverge from the pre-M3 text extraction | MEDIUM | Fold table cells into text (no content loss); a regression test asserts text-only output for a table+image fixture | implementer |
| `documents.ts` already > 500 LoC (#83) — M4 adds to it | MEDIUM (accepted) | Extract `resolveIngestMode` helper; net additions minimal; the LoC debt is pre-existing (#83), not introduced by M4 | product |
| Metering scope (full analytics table) under-delivered | LOW (accepted) | Lean per-doc mode persistence satisfies "measurable"; full ingest_events is a documented followup | product |

## Unresolved Questions

- Whether `fast` should also skip audio/video transcription cost — resolved NO (D3, AV orthogonal);
  the tier gates documents only.
- Whether to expose a per-collection default mode — deferred (YAGNI; per-document mode suffices; a
  collection default is a followup if requested).

## Global Definition of Done

- All four phases' DoD met; every task's TDD green.
- Full canonical regression green: typecheck (4/4), core unit + integration, api contract +
  integration, core+api lint clean.
- `/code-quality ingest-tiers` verdict ∈ {PASS, PASS_WITH_CAVEATS}.
- CHANGELOG `[Unreleased]` updated; zero new deps (confirmed by `/deps-audit`).
- No NEW file exceeds 500 LoC.
- `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

Phase 4 (T4.1) IS the integration validation gate: the real-Postgres e2e proving the fast-vs-hi_res
chunk-type delta on the same document. The plan is not complete until T4.1 + the full canonical
regression are green.
