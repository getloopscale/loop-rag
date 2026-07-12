---
slug: ocr-gap-connectors
issue: 104
created_at: 2026-07-12
goal: Extend the image-only-PDF ocr_gap signal to the connector ingest paths (binary connectors) + clear a stale ocr_gap on every JSON re-ingest, proven by a connector contract test ingesting the committed scanned-image-only.pdf fixture and asserting metadata.ocr_gap
---

# Plan: #104 — extend `ocr_gap` to connectors + stale-flag-clear on re-ingest

> **Version 1.0** — #103 surfaced `metadata.ocr_gap` for image-only/scanned PDFs on the two direct document-creation paths (multipart upload + `PUT /:id/file`). #104 closes the remaining uncovered paths the #103 review disclosed: (a) the binary **connector** ingest paths (S3 / Box / Dropbox / GitHub / Microsoft365) which sync scanned PDFs with no signal, and (b) the JSON **re-ingest** paths (`PUT /:id/raw`, `PUT /:id/url`) which never clear a stale `ocr_gap`. The fix extends the core `SourceContent` with an optional `ocr_gap`, computes it in the binary connectors' `fetch()` (where the PDF bytes exist) via the existing `detectPdfOcrGap`, threads it through `connector-sync` into the document metadata, and clears a stale flag in the shared `reingestMetadata` helper (one line → all re-ingest paths). `POST /v1/documents/url` is DISCLOSED as still-uncovered — its content is fetched as a UTF-8 **string** (no binary `buf`), so it cannot page-count a PDF; that is a deeper "URL ingest does not handle binary" gap, not an `ocr_gap` wiring gap. Zero new runtime dependencies. Closes the connector + stale-clear parts of #104.

## Goal

> "Enable connector-ingested image-only PDFs (S3 / Box / Dropbox / GitHub / Microsoft365) to carry the `metadata.ocr_gap = true` signal, and ensure every JSON re-ingest clears a stale `ocr_gap`, measured by a connector contract test that syncs the committed `scanned-image-only.pdf` fixture through a fake client and asserts the persisted document's `metadata.ocr_gap === true` (and a text source asserts no `ocr_gap`)."

## Context

The #103 review (agents on `git diff …`) explicitly disclosed two uncovered ingest surfaces and I filed **#104** to track them: (1) connector paths share `fileToText` but never signal `ocr_gap`; (2) `POST /v1/documents/url` defers extraction to the worker with no `buf`; (3) the JSON re-ingest paths don't clear a stale flag. Deep research (2 Explore agents + direct reads) established: the binary connectors have `buf` + `mime` at `fetch()` (feasible); `connector-sync` is the single chokepoint where connector metadata is built; `reingestMetadata` (shared by `PUT /:id/raw` + `/url` + the already-correct `/file`) only strips `job_id`; and `fetchDocumentContent` returns `Promise<string>` (so `POST /url` has no binary bytes — out of scope, disclosed).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/connectors/connector.ts` | ~60 | pre-M12 | `SourceContent { text, mimeType }` — the connector `fetch()` return contract | additive `ocr_gap?: boolean` (optional → all existing connectors compile unchanged) |
| `packages/api/src/server/handlers/_internal/helpers.ts` | ~210 | pre-M11 | `reingestMetadata(existing, extra)` strips `job_id` (`:200`) | add `delete next['ocr_gap']`; existing `job_id` strip preserved |
| `packages/api/src/server/connectors/_connector-extract.ts` (NEW) | 0 | — | shared connector extract helper (fileToText + detectPdfOcrGap) | — |
| `packages/api/src/server/connectors/_connector-extract.test.ts` (NEW) | 0 | — | helper unit test | — |
| `packages/api/src/server/connectors/s3-connector.ts` | ~110 | M15 | S3 binary ingest; `fileToText(buf, ref.mimeType, ref.name)` (`:97`) | swap to the shared extract; behavior identical for non-PDF |
| `packages/api/src/server/connectors/box-connector.ts` | ~90 | M18 | Box binary ingest; `fileToText(buf, …)` (`:66`) | same |
| `packages/api/src/server/connectors/dropbox-connector.ts` | ~110 | M12 | Dropbox binary ingest; `fileToText(buf, …)` (`:98`) | same |
| `packages/api/src/server/connectors/github-connector.ts` | ~110 | M17 | GitHub binary ingest; `fileToText(buf, …)` (`:100`) | same |
| `packages/api/src/server/connectors/microsoft365-connector.ts` | ~170 | M14 | M365 binary ingest; `fileToText(buf, …)` (`:158`) | same |
| `packages/api/src/server/connectors/connector-sync.ts` | ~230 | M12 | drives sync: `content = connector.fetch(src)` (`:193`) → `resolveIngest(…, metadata:{raw_content, connector, ingest_mode})` (`:223`) | thread `content.ocr_gap` into metadata; existing fields unchanged |
| `packages/api/src/server/connectors/connector-sync.test.ts` (or a NEW ocr-gap connector test) | (exists) | M12 | connector-sync contract tests | — |

Every file in a `#### Files to edit` block appears here.

### Current callers / dependents

- **Symbol:** `SourceContent` in `core/src/domain/connectors/connector.ts:29` — implemented by every connector's `fetch()` (return type) and consumed at `connector-sync.ts:193`. Adding an optional field is backward-compatible (existing connectors that return `{text, mimeType}` still satisfy it).
- **Symbol:** `reingestMetadata` in `handlers/_internal/helpers.ts:195` — callers: `documents.ts` `PUT /:id/raw` (`:744`), `PUT /:id/url` (`:817`), `documents-content.ts` `PUT /:id/file` (`:197`). Adding the `ocr_gap` strip here fixes stale-flag-clear for ALL three in one place. `PUT /:id/file` already deletes `ocr_gap` explicitly (`documents-content.ts:204`) then re-detects — that explicit delete becomes redundant-but-harmless (it re-sets the fresh verdict after).
- **Symbol:** `detectPdfOcrGap` in `api/src/server/ingest/ocr-gap.ts` (#103) — reused verbatim by the connector extract helper (the binary connectors have `buf`+`mime`+`text`).
- **Symbol:** the 5 binary connectors' `fetch()` calling `fileToText(buf, …)` — the swap sites.
- **Fact (out of scope, disclosed):** `fetchDocumentContent` (`documents-url-fetch.ts:75`) returns `Promise<string>` — `POST /v1/documents/url` never holds binary PDF bytes, so `detectPdfOcrGap` (which page-counts via unpdf) cannot run there. This is a deeper URL-binary-ingest limitation, not an `ocr_gap` wiring gap; recorded in Unresolved Questions + #104.

### Domain glossary

- **`ocr_gap`** — server-authoritative metadata flag: this PDF is image-only (extracted text ≪ page count) and needs OCR. Set by #103 on direct uploads; #104 extends it to connectors.
- **`SourceContent`** — what a connector's `fetch()` returns for one source: the extracted `text` + `mimeType` (+ #104: an optional `ocr_gap`).
- **binary connector** — a connector that downloads file bytes (S3/Box/Dropbox/GitHub/M365) and runs `fileToText(buf, mime, name)` — as opposed to HTML-text connectors (Gmail/Confluence/Zendesk/Web-crawler) which have no binary PDF to gap-detect.
- **stale `ocr_gap`** — a flag left on a document from a prior scanned-PDF ingest; a later re-ingest that now yields text MUST clear it (server-authoritative).

### Architecture boundaries affected

- `rules/architecture.md § 2` (DIP): `SourceContent` is a core domain contract; connectors (api adapters) implement it. Adding an optional field to the port is a contract extension, not a boundary violation. `detectPdfOcrGap` stays in api (it needs the api-side page-count seam) — the connectors compose it.
- `rules/error-handling.md` (fail-soft at ingest): `detectPdfOcrGap` is already fail-soft (returns false on any error) — a connector never fails a sync because of gap detection.

## Prior Art & Related Work

- **In-repo (#103 — the detector + the pattern):** `packages/api/src/server/ingest/ocr-gap.ts` (`detectPdfOcrGap`), `documents-content.ts:197-211` (the clear-then-detect-then-set pattern the connector path mirrors), and the committed fixtures `packages/api/tests/fixtures/scanned-image-only.pdf` / `text-layer.pdf` (reused for the connector proof — CI-safe, tracked).
- **In-repo (connector chokepoint):** `packages/api/src/server/connectors/connector-sync.ts:193-225` — the single place connector metadata is built; the `ocr_gap` thread point.
- **In-repo (re-ingest helper):** `packages/api/src/server/handlers/_internal/helpers.ts:195` `reingestMetadata` — the one-line stale-clear.
- **Follow-up issue:** **#104** (this) — filed from the #103 review; its body already lists connectors + url + stale-clear.
- **Discovery (honest):** external `/discover` SKIPPED — this is in-repo wiring of the shipped #103 detector into more paths; the deep-research phase was an internal sweep of the worker/connector/re-ingest paths (2 Explore agents + direct reads). Per `cycle-discover § Do NOT trigger DISCOVER for questions answered by reading your own code`.
- **Patterns skills:** (none — `ls .claude/skills/*-patterns/` returns no matches).

## Objective

- [ ] Sub-goal 1 — `SourceContent` carries an optional `ocr_gap`; a shared connector extract helper computes it (fileToText + detectPdfOcrGap) once.
- [ ] Sub-goal 2 — the 5 binary connectors return `ocr_gap` from `fetch()`; `connector-sync` threads it into the document metadata.
- [ ] Sub-goal 3 — `reingestMetadata` clears a stale `ocr_gap` on every JSON re-ingest (raw / url / file).
- [ ] Sub-goal 4 — a connector contract test proves a synced scanned PDF → `metadata.ocr_gap:true` (and a text source → none) using the committed fixture.

## ADRs

### D1 — Detect at the connector `fetch()` (where the bytes are), thread via `SourceContent.ocr_gap` → `connector-sync` metadata

- **Decision:** compute `ocr_gap` inside each binary connector's `fetch()` via a shared `extractConnectorSource(buf, mime, name)` helper, carry it on `SourceContent.ocr_gap`, and set `metadata.ocr_gap` in `connector-sync`'s `resolveIngest` call.
- **Rationale:** the connector `fetch()` is the ONLY place a connector holds the PDF `buf` (needed for the page-count heuristic) — `connector-sync` and `resolveIngest` see only the extracted text. Extending the return contract is the minimal, DIP-clean thread. A single shared helper keeps the 5 connectors DRY.
- **Alternatives considered:** (a) thread the raw `buf` all the way to `connector-sync` and detect there — rejected: changes 5 `fetch()` signatures to return bytes (heavier + leaks binary up the stack). (b) detect in the worker — rejected: the worker only has the UTF-8 string (no `buf`, no `mime`); same blocker as `POST /url`. (c) put detection in the `fileToChunks` funnel — rejected (as in #103 D3): changing the shared return type ripples to ~15 callers.
- **Consequences:** the 5 binary connectors gain the signal via a one-line helper swap; HTML-text connectors are untouched (no PDF `buf` to gap).

### D2 — Stale-flag-clear lives in the shared `reingestMetadata` (one place, all re-ingest paths)

- **Decision:** add `delete next['ocr_gap']` to `reingestMetadata`.
- **Rationale:** all three re-ingest paths (`/raw`, `/url`, `/file`) route through this helper. Clearing here fixes the stale-flag bug once (server-authoritative: a re-ingest re-derives the flag; `/file` re-detects + re-sets, `/raw` + `/url` correctly leave it absent since they carry text). DRY.
- **Alternatives considered:** clear it inline in each of `/raw` + `/url` — rejected: duplicative; the helper is the shared seam.
- **Consequences:** `documents-content.ts:204`'s explicit `delete` becomes redundant (harmless — it deletes then re-sets the fresh verdict); a test asserts a text re-ingest over a flagged doc clears it.

### D3 — `POST /v1/documents/url` is explicitly OUT of scope (deeper binary-ingest gap), disclosed not hidden

- **Decision:** do NOT attempt `ocr_gap` on `POST /url`; document why in Unresolved Questions + #104.
- **Rationale:** `fetchDocumentContent` returns a `string` — a URL PDF is UTF-8-decoded into `raw_content` (binary integrity already lost), so there is no `buf` to page-count and, more fundamentally, PDF-via-URL does not extract correctly today. Forcing `ocr_gap` there would be a workaround on a path that doesn't handle binary PDFs. The honest move is to disclose it as a separate, larger gap.
- **Alternatives considered:** heuristically flag any short `raw_content` on `POST /url` — rejected: false-positives on legitimately short URL text; not the same signal.
- **Consequences:** URL-ingested scanned PDFs remain unflagged; tracked in #104 as the deeper "URL binary ingest" follow-up.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `POST /url` scanned PDFs still unflagged (out of scope) | Medium | D3: disclosed in Unresolved Questions + #104; it is a deeper binary-ingest gap, not hidden | eng |
| Connector re-sync carries a stale `ocr_gap` on a text update | Low | the connector always sets `ocr_gap` fresh (or omits it) in the metadata it passes; the shared `reingestMetadata` clear covers the HTTP re-ingest paths; a connector test asserts a text source has no flag | eng |
| Extending `SourceContent` breaks a connector impl | Low | additive OPTIONAL field → every existing `{text, mimeType}` return still satisfies the type (tsc-verified) | eng |
| Per-source page-count adds latency to connector sync | Low | only for `application/pdf` sources; a fast unpdf parse; fail-soft; negligible vs the download + extraction | eng |

## Unresolved Questions

- Q1 — `POST /v1/documents/url` scanned PDFs: out of scope (D3) — `fetchDocumentContent` returns a string, so there is no binary `buf` to page-count, and PDF-via-URL does not extract correctly today. This is a deeper "URL ingest does not handle binary files" gap tracked in **#104**; closing it needs a binary-URL-fetch path, not `ocr_gap` wiring. `/edge-case-plan` to confirm no cheap partial signal is worth adding on the string path.

## Dependency Graph

```
Phase 0 (stale-flag-clear in reingestMetadata) ─┐
                                                 ├──▶ Phase 2 (connector contract proof)
Phase 1 (SourceContent.ocr_gap + helper + 5 connectors + sync) ─┘
                                                 ▼
                                          Final Phase (integration validation)
```

Phase 0 + Phase 1 are independent (different files); Phase 2 depends on Phase 1 (the connector wiring). Phase 0 is a standalone one-liner + test.

---

## Phase 0: Stale-flag-clear on every re-ingest

**Objective:** a re-ingest never keeps a stale `ocr_gap` from a prior scanned-PDF ingest.

### T0.1 — `reingestMetadata` clears `ocr_gap`

#### Objective
Add `delete next['ocr_gap']` to `reingestMetadata` so `PUT /:id/raw` + `/url` + `/file` all drop a stale flag (server re-derives it).

#### Why this step (action + reasoning)
1. **What:** one line in the shared re-ingest metadata helper.
2. **Why now:** D2 — a doc flagged `ocr_gap:true` (scanned PDF) then re-ingested as raw text keeps the stale flag today (`reingestMetadata` only strips `job_id`). This is a small correctness bug independent of the connector work.

#### Evidence
`handlers/_internal/helpers.ts:200` — `delete next['job_id'];` (the only current strip). `documents-content.ts:204` — the `/file` path already deletes `ocr_gap` explicitly (this makes the helper the single seam).

#### Files to edit
```
packages/api/src/server/handlers/_internal/helpers.ts — add delete next['ocr_gap']
packages/api/src/server/handlers/_internal/helpers.test.ts (or a re-ingest contract test) — RED
```

#### Deep file dependency analysis
- `reingestMetadata(existing, extra)` = `{...existing, ...extra}` minus `job_id`. Adding `delete next['ocr_gap']` means a re-ingest starts from a cleared flag; `extra` never re-adds it, and the `/file` path re-detects + re-sets AFTER calling the helper (documents-content.ts) so its fresh verdict still wins.

#### Deep Dives
- `const next = {...existing, ...extra}; delete next['job_id']; delete next['ocr_gap']; return next;`

#### Tasks
1. Add the `ocr_gap` delete.

#### TDD
```
RED:  reingest_clears_stale_ocr_gap() — reingestMetadata({ocr_gap:true, job_id:'j', k:1}, {k:2}) has no 'ocr_gap' (and no 'job_id'), k===2
GREEN: add the delete
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test -- helpers
```

#### Concurrency tests

(none — single-threaded). Pure object transform.

#### Acceptance Criteria
- [ ] a test asserts `reingestMetadata` strips a stale `ocr_gap` (and still strips `job_id`, preserves other keys)
- [ ] Pass: lint exits 0; file ≤ 500 lines

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test -- helpers` exits 0 (the stale-clear test passes); `pnpm --filter @usetheo/rag-api typecheck` exits 0

---

## Phase 1: Connector `ocr_gap` — detect at fetch, thread through sync

**Objective:** a binary connector that syncs an image-only PDF sets `metadata.ocr_gap = true` on the created document.

### T1.1 — `SourceContent.ocr_gap` + shared extract helper + 5 connectors + `connector-sync` thread

#### Objective
Add optional `ocr_gap` to `SourceContent`; add `extractConnectorSource(buf, mime, name): Promise<SourceContent>` (fileToText + detectPdfOcrGap); swap the 5 binary connectors' `fileToText` call to it; thread `content.ocr_gap` into `connector-sync`'s `resolveIngest` metadata.

#### Why this step
1. **What:** the connector-path detection + threading (D1).
2. **Why now:** T0.1 is independent; this is the substantive connector coverage. The binary connectors are the only place the PDF `buf` exists.

#### Evidence
`core/.../connector.ts:29` (`SourceContent`), the 5 `fileToText(buf, …)` sites (`s3:97`, `box:66`, `dropbox:98`, `github:100`, `microsoft365:158`), `connector-sync.ts:193,223` (fetch + resolveIngest metadata).

#### Files to edit
```
packages/core/src/domain/connectors/connector.ts — add readonly ocr_gap?: boolean to SourceContent
packages/api/src/server/connectors/_connector-extract.ts (NEW) — extractConnectorSource helper
packages/api/src/server/connectors/_connector-extract.test.ts (NEW) — RED helper test
packages/api/src/server/connectors/s3-connector.ts — use the helper
packages/api/src/server/connectors/box-connector.ts — use the helper
packages/api/src/server/connectors/dropbox-connector.ts — use the helper
packages/api/src/server/connectors/github-connector.ts — use the helper
packages/api/src/server/connectors/microsoft365-connector.ts — use the helper
packages/api/src/server/connectors/connector-sync.ts — thread content.ocr_gap into metadata
```

#### Deep file dependency analysis
- `extractConnectorSource(buf, mime, name)` returns `{ text, mimeType: mime, ...(gap ? { ocr_gap: true } : {}) }` where `text = await fileToText(buf, mime, name)` and `gap = await detectPdfOcrGap({ mime, buf, text })`. Each binary connector replaces `const text = await fileToText(buf, ref.mimeType, ref.name); return { text, mimeType: ref.mimeType };` with `return extractConnectorSource(buf, ref.mimeType, ref.name);`. `connector-sync` adds `...(content.ocr_gap === true ? { ocr_gap: true } : {})` to the `metadata` object. Fail-soft is inherited from `detectPdfOcrGap`.

#### Deep Dives
- `SourceContent`: `readonly ocr_gap?: boolean;` (optional → backward-compatible).
- helper: one place does fileToText + detectPdfOcrGap.
- sync metadata: `{ raw_content: content.text, connector: conn.provider_id, ingest_mode: 'fast', ...(content.ocr_gap === true ? { ocr_gap: true } : {}) }`.

#### Tasks
1. Extend `SourceContent`.
2. Write `extractConnectorSource` + its test.
3. Swap the 5 binary connectors.
4. Thread `ocr_gap` in `connector-sync`.

#### TDD
```
RED:  extract_helper_flags_image_only_pdf() — extractConnectorSource(scannedPdfBuf, 'application/pdf', 'scan.pdf') → { ocr_gap: true }
RED:  extract_helper_no_gap_for_text() — a text/plain buf → no ocr_gap
RED:  extract_helper_no_gap_for_text_pdf() — the committed text-layer.pdf buf → no ocr_gap
GREEN: implement helper + SourceContent field + connector swaps + sync thread
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test -- _connector-extract
```

#### Concurrency tests

(none — single-threaded). Per-source extraction; no shared mutable state across sources.

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] `pnpm -r typecheck` exits 0 with `readonly ocr_gap?: boolean` added to `SourceContent` (proves all 5 connectors + connector-sync still satisfy the extended contract)
- [ ] `_connector-extract.test.ts` asserts `extractConnectorSource(scannedBuf,'application/pdf','scan.pdf')` returns `ocr_gap:true` for the committed `scanned-image-only.pdf` AND returns no `ocr_gap` for a `text/plain` buf and for the committed `text-layer.pdf`
- [ ] a `connector-sync` test asserts the metadata object passed to `resolveIngest` contains `ocr_gap:true` when `content.ocr_gap === true` (and omits it otherwise) — proving the thread is wired
- [ ] each of the 5 binary connectors (`s3/box/dropbox/github/microsoft365`) calls `extractConnectorSource` in its `fetch()` (verified by `grep -c extractConnectorSource` == 5 across the connector sources)
- [ ] Pass: coverage ≥ 90% on changed files; `pnpm --filter @usetheo/rag-api lint` exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test -- _connector-extract` exits 0 (helper tests pass); `pnpm -r typecheck` exits 0

---

## Phase 2: Prove a connector sync of a scanned PDF flags `ocr_gap`

**Objective:** an end-to-end connector sync of the committed image-only PDF sets `metadata.ocr_gap:true` on the persisted document.

### T2.1 — Connector contract test (fake client → scanned PDF → ocr_gap)

#### Objective
Add a contract test that drives `connector-sync` (or a binary connector's `fetch` + sync) with a fake client returning the committed `scanned-image-only.pdf` bytes, and asserts the created document's `metadata.ocr_gap === true`; a text source asserts no `ocr_gap`.

#### Why this step
1. **What:** the E2E proof (Goal metric) for the connector path.
2. **Why now:** last; depends on Phase 1. The "eat your own cooking" gate over a real image-only PDF.

#### Evidence
`packages/api/src/server/connectors/connector-sync.test.ts` — the existing sync harness (fake connector + in-memory repo). `packages/api/tests/fixtures/scanned-image-only.pdf` / `text-layer.pdf` — committed CI-safe fixtures (#103).

#### Files to edit
```
packages/api/src/server/connectors/connector-ocr-gap.test.ts (NEW) — sync a scanned PDF via a fake connector → assert metadata.ocr_gap
```

#### Deep file dependency analysis
- Mirror the existing connector-sync test harness: a fake `Connector` whose `fetch()` returns `extractConnectorSource(scannedBuf, 'application/pdf', 'scan.pdf')` (or a fake client feeding a binary connector). Run one sync; read the created document from the in-memory repo; assert `metadata.ocr_gap === true`. A second source (text) asserts absent.

#### Deep Dives
- Reuse `readFileSync(new URL('../../../../tests/fixtures/scanned-image-only.pdf', import.meta.url))` (the #103 tracked fixture) for the scanned bytes; assert the persisted doc metadata.

#### Tasks
1. Write the connector ocr-gap contract test.

#### TDD (contract proof)
```
RED:  connector_sync_flags_scanned_pdf() — sync a source whose fetch yields the scanned PDF → created doc metadata.ocr_gap === true (fails before Phase 1)
RED:  connector_sync_no_gap_for_text_source() — a text source → no ocr_gap
GREEN: with Phase 1 wired → both pass
REFACTOR: None expected
VERIFY: pnpm --filter @usetheo/rag-api test -- connector-ocr-gap
```

#### Concurrency tests

(none — single-threaded). Sequential sync in the test harness.

#### Failure scenarios (external I/O) — see the plan-level § Failure scenarios

#### Acceptance Criteria
- [ ] the connector contract test asserts a synced image-only PDF → `metadata.ocr_gap === true`, and a text source → no `ocr_gap`, over the committed fixture
- [ ] Pass: lint exits 0

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test -- connector-ocr-gap` exits 0 (the connector contract test passes)

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | re-ingest keeps a stale `ocr_gap` | T0.1 | `reingestMetadata` strips it (raw/url/file) |
| 2 | connectors never signal `ocr_gap` | T1.1 | `SourceContent.ocr_gap` + helper + 5 connectors + sync thread |
| 3 | DRY across 5 connectors | T1.1 | one shared `extractConnectorSource` helper |
| 4 | detection must be fail-soft in sync | T1.1 | inherited from `detectPdfOcrGap` (returns false on error) |
| 5 | no E2E proof over a real scanned PDF via a connector | T2.1 | connector contract test over the committed `scanned-image-only.pdf` |
| 6 | `POST /url` scanned PDFs (deeper gap) | (disclosed) | out of scope (D3) — string-only fetch; tracked in #104 |

**Coverage: 5/5 in-scope gaps covered (100%); #6 explicitly disclosed out-of-scope.**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint`
- [ ] File-size budget respected (per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] Backward compatibility preserved — `pnpm -r typecheck` exits 0 after adding the optional `SourceContent.ocr_gap` (proves HTML-text connectors + non-PDF sources compile unchanged), and the pre-#104 connector-sync tests still pass
- [ ] Plan-specific: `pnpm --filter @usetheo/rag-api test -- connector-ocr-gap` asserts a synced image-only PDF → `metadata.ocr_gap:true` over the committed `scanned-image-only.pdf` fixture
- [ ] Runtime-metric proof — the connector contract test reads back the created document and asserts `metadata.ocr_gap === true` (the observable signal a connector-synced scanned PDF fires)
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `unpdf getDocumentProxy` (page count) | malformed PDF from a connector → page-count throws | inject a throwing page-count in the helper unit test | fail-soft: `detectPdfOcrGap` → false, the connector still syncs the doc (no flag), never throws |
| connector download (external) | binary bytes of a scanned PDF | fake client returns the committed `scanned-image-only.pdf` | `metadata.ocr_gap = true` on the created doc; document still ingested |
| re-ingest | a text re-ingest over a flagged doc | `reingestMetadata({ocr_gap:true}, {…})` | stale flag cleared (server-authoritative) |

## Final Phase: Integration Validation (MANDATORY)

Runs after all phases. NOT done until:

- [ ] `pnpm -r test` + `pnpm -r typecheck` + `pnpm -r lint` all green
- [ ] the connector `ocr-gap` contract test + the helper + the stale-clear test are green in the full run
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}
- [ ] `/review` = READY_TO_MERGE
