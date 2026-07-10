# Review: multimodal-content-type-foundation (ROADMAP-v2 M0)

**Date:** 2026-07-05
**Reviewers (spawned agents):** 5 parallel (architecture, tests, security/data-pipeline, cross-validation, wiring) + 1 adversarial re-verify
**Verdict:** READY_TO_MERGE

## Verdict trail

| Round | Agents | Outcome |
|---|---|---|
| 1 — parallel review | 5 (architecture, tests, security, cross-validation, wiring) | NEEDS_FIXES — 2 HIGH + 3 MEDIUM |
| 2 — remediation | — | both HIGH fixed, 3 MEDIUM test-gaps closed |
| 3 — adversarial re-verify | 1 (skeptic) | both fixes CONFIRMED_FIXED; 1 new MEDIUM (staleness) |
| 4 — staleness remediation | — | fixed + regression test |
| Final | — | **READY_TO_MERGE** |

## Findings and resolutions

### HIGH-1 — production wiring gap (wiring reviewer)
The OCR `content_type` was **orphan in production**: the upload handler flattens the file
to text (`fileToText`, losing loader meta) and the worker used a hardcoded TXT loader, so a
real image upload landed `content_type='text'`, never `'image'`. The plan/CHANGELOG "OCR→image
end-to-end" claim was false on the real path.
**Fix:** derive modality from the upload MIME (`mimeToContentType`), persist it on the document
metadata (multipart handler), read it in the worker, thread it doc-level through `storeStage` →
`insertChunksAndEmbeddings` (precedence `fragment.meta.contentType ?? docContentType ?? 'text'`).
**Proof:** `worker-pipeline.integration.test.ts` — the REAL production worker tags chunks `image`
for an image upload, `text` for a plain doc. CHANGELOG corrected to the precise, true claim.

### HIGH-2 — `$not` over a promoted column (architecture + security + tests, 3-agent consensus)
`composeNot` emitted a metadata NULL-guard for the promoted `content_type` (always NULL in the
column model) → `{$not:{content_type:'image'}}` matched every row (silent over-retrieval).
**Fix:** `composeNot` honors `PROMOTED_COLUMNS` → plain `NOT (pred)` against the NOT NULL column.
**Proof:** unit (`NOT (c.content_type = $1::text)`, no `c.metadata`) + e2e exclusion test.

### MEDIUM (tests) — closed
- heading-aware chunker `contentType` propagation test.
- keyword-retriever column read test.
- promoted-column typed-error negatives (`$gt`/`$in`-nonarray/`$in`-empty) + `$nin`.

### MEDIUM — re-ingest modality staleness (adversarial re-verify)
A doc uploaded as image then re-ingested via `PUT /:id/raw|/url|/file` kept the stale `image`.
**Fix:** thread a reset `content_type` into `reingestMetadata` at all three sites (raw/url → `text`,
`/file` → `mimeToContentType(mime)`). Regression test: image doc re-ingested as text → chunks
re-tagged `text`.

## Quality gates (final)

| Gate | Result |
|---|---|
| typecheck (core/api/sdk/mcp) | ✅ 4/4 Done |
| core unit | ✅ 587/587 |
| core integration (real PG) | ✅ 282 passed / 4 skipped |
| api contract | ✅ 1141 passed / 3 todo |
| api integration (real PG) | ✅ 138 passed |
| lint (touched files) | ✅ clean (6 pre-existing warns in untouched files) |
| /code-quality | ✅ PASS |

## Coverage of the plan tasks

T1.1 (migration) · T1.2 (write path) · T1.3 (OCR tag) · T2.1 (retriever read) · T2.2 (filter
promotion) · T3.1 (e2e) — all implemented, each with a passing test. ADRs D1–D4 reflected in code.
Coverage Matrix 100%. Zero new runtime deps. CHANGELOG updated (Rule 6).

## Wiring triad (final)

- **Caller:** real production ingest worker tags chunks from the upload MIME (proven).
- **Integration test:** real-PG proofs at both the core pipeline and the api worker level.
- **Observability:** `content_type` surfaced on every `ScoredChunk` in `/v1/retrievals` + `/v1/answers`.

## Handoff decision

**READY_TO_MERGE** — no BLOCKER; both HIGH fixed + adversarially re-verified; all MEDIUMs closed;
full suites green against real Postgres.
