# Plan: m1-document-content — Document content, summary, and file replacement endpoints

> **Version 1.0** — adds `GET /v1/documents/:id/content`, `GET /v1/documents/:id/summary`, and `PUT /v1/documents/:id/file` (multipart replacement). Quick wins from the Ragie parity roadmap M1. `content` returns the stored `metadata.raw_content`. `summary` generates an LLM summary via the pipeline. `file` replacement reuses the existing `file-to-text.ts` converter + EC-1/EC-2/EC-3 patterns from `r4-api-documents-file-upload`.

## Goal

> "Add 3 document content endpoints so that `GET /v1/documents/:id/content` returns the processed text, `GET /v1/documents/:id/summary` returns an LLM-generated summary, and `PUT /v1/documents/:id/file` replaces content via multipart upload, measured by `packages/api/tests/contract/documents-content.contract.test.ts` returning GREEN with ≥ 8 assertions."

## Baseline Context

### Files that will be touched

| File | LoC today | Why | Invariants |
|---|---|---|---|
| `packages/api/src/server/handlers/documents-content.ts` (NEW) | 0 | 3 new endpoints in separate handler (documents.ts is 642 LoC — SRP) | ≤ 120 LoC |
| `packages/api/src/server/app.ts` | ~300 | Register new handler | LoC ≤ 310 |
| `packages/api/tests/contract/documents-content.contract.test.ts` (NEW) | 0 | Contract tests | ≤ 80 LoC |
| `CHANGELOG.md` | — | Entry | — |

### Current callers

- `metadata.raw_content` is written by: `POST /documents/raw` (L301), `POST /documents` multipart (L513), `PUT /documents/:id/raw` (L558), `PUT /documents/:id/url` (L633)
- `pipeline.answer()` is called by: `POST /v1/answers` handler (L97 in answers.ts)
- `file-to-text.ts` is called by: `POST /documents` multipart handler (L496)

## Prior Art & Related Work

- **Internal:** `r4-api-documents-file-upload` plan (rc.20) — EC-1/EC-2/EC-3 patterns for PUT
- **External (Ragie):** `GET /documents/{id}/content`, `GET /documents/{id}/summary` (BETA), `PUT /documents/{id}/file`

## Objective

- [ ] `GET /v1/documents/:id/content` returns `{content: string}` from `metadata.raw_content`
- [ ] `GET /v1/documents/:id/summary` returns `{summary: string}` via LLM
- [ ] `PUT /v1/documents/:id/file` replaces via multipart + re-ingests (mirrors PUT raw pattern)
- [ ] Not-found → 404 for all
- [ ] Content not available (no raw_content in metadata) → 404 with message
- [ ] All existing tests still pass

## ADRs

### D1 — Separate handler file (SRP)

**Decision:** New `documents-content.ts` handler. `documents.ts` is 642 LoC — adding 3 more endpoints violates the ~600 LoC budget.

**Alternatives rejected:**
- Add to documents.ts: rejected — already at LoC cap
- Merge into chunks handler: rejected — different domain concern

### D2 — Summary uses pipeline.answer with canned prompt

**Decision:** `GET /summary` calls `pipeline.answer("Provide a concise summary of the following document.", {collection})` using the doc's `raw_content` as context. Response is `{summary: string, model: string}`. Requires pipeline injection.

**Alternatives rejected:**
- Store pre-computed summary: rejected — requires background job + new column; YAGNI for M1
- Dedicated summarization endpoint on pipeline: rejected — answer() already does this

### D3 — PUT file reuses file-to-text + EC patterns

**Decision:** Same pattern as PUT raw: cancel active job (EC-3), delete chunks (EC-2), transition to pending (EC-1), convert file to text via `fileToText()`, update metadata.raw_content, enqueue.

**Alternatives rejected:**
- Different pattern from PUT raw: rejected — unnecessary divergence

## Dependency Graph

```
T1.1 (GET /content + GET /summary + PUT /file handler)
  ↓
T1.2 (app.ts wiring)
  ↓
T2.1 (contract tests + CHANGELOG)
```

## Phases

### T1.1 — `documents-content.ts` handler

#### Why this step
Three new endpoints in a dedicated handler file to keep SRP. Content endpoint is trivial (read metadata). Summary endpoint uses pipeline. File PUT reuses existing patterns.

#### Files to edit
- `packages/api/src/server/handlers/documents-content.ts` (NEW)

#### TDD
```ts
// GET content → 200 with content field
// GET content on doc without raw_content → 404
// GET summary → requires pipeline (503 without)
// PUT file multipart → 202 (with queue) or 503 (without)
```

#### Acceptance criteria
- [ ] `GET /v1/documents/:id/content` returns `{content}` from metadata.raw_content
- [ ] Returns 404 when doc not found OR raw_content missing
- [ ] `GET /v1/documents/:id/summary` returns `{summary}` via pipeline.answer
- [ ] Returns 503 when pipeline not available
- [ ] `PUT /v1/documents/:id/file` accepts multipart, converts, re-ingests
- [ ] EC-1/EC-2/EC-3 patterns applied on PUT file

#### DoD
- Typecheck clean; handler complete.

### T1.2 — app.ts wiring

#### Why this step
Register the new handler in createApp.

#### Files to edit
- `packages/api/src/server/app.ts` (modify)

#### TDD
- Verified via T2.1 contract tests.

#### Acceptance criteria
- [ ] `registerDocumentsContentRoutes(app, deps)` called in createApp
- [ ] Dependencies injected (repository, chunksRepository, pipeline, queue)

#### DoD
- Typecheck clean; endpoints reachable.

### T2.1 — Contract tests + CHANGELOG

#### Why this step
Validation + housekeeping.

#### Files to edit
- `packages/api/tests/contract/documents-content.contract.test.ts` (NEW)
- `CHANGELOG.md` (modify)

#### TDD
```ts
// content: GET → 200, not-found → 404
// summary: GET → 503 (no pipeline in contract tests)
// file: PUT multipart → 503 (no queue)
```

#### Acceptance criteria
- [ ] 8+ tests GREEN
- [ ] CHANGELOG entry
- [ ] All gates exit 0

#### DoD
- All gates GREEN.

## Coverage Matrix

| # | Requirement | Mapped to |
|---|---|---|
| 1 | GET content → 200 | T1.1, T2.1 |
| 2 | GET content not found → 404 | T1.1, T2.1 |
| 3 | GET summary → LLM response | T1.1, T2.1 |
| 4 | PUT file multipart → re-ingest | T1.1, T2.1 |
| 5 | EC-1/EC-2/EC-3 on PUT file | T1.1 |
| 6 | app.ts wiring | T1.2 |
| 7 | CHANGELOG | T2.1 |

**Coverage: 7/7 (100%).**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| 1 | Summary endpoint is slow (LLM call per request) | MEDIUM | Document in API response that it's on-demand; caching deferred |
| 2 | raw_content may be large (10 MiB cap) | LOW | Bounded by MAX_RAW_CONTENT_BYTES; streaming deferred |

## Unresolved Questions

(none)

## Failure scenarios

| Scenario | Behavior |
|---|---|
| Document has no raw_content (old doc, pre-file-upload) | 404 `{error: 'content_not_available'}` |
| Pipeline not injected (no OpenAI key) | Summary returns 503 |
| Queue unavailable | PUT file returns 503 |

## Global Definition of Done

- [ ] `pnpm -r typecheck` GREEN
- [ ] `pnpm -r lint` GREEN
- [ ] `pnpm --filter @usetheo/rag-api test` GREEN (≥ +8 new tests)
- [ ] CHANGELOG entry

## Final Phase: Integration Validation

T2.1 IS this phase.
