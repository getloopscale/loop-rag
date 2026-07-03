# Review: ingest-robustness (M11)

**Date:** 2026-07-03
**Reviewers:** 5 specialist agents (architecture, tests, wiring, cross-validation, domain api-design/data-pipeline) + 2 adversarial re-review agents
**Verdict:** READY_TO_MERGE

## Findings summary

| Round | BLOCKER | HIGH | MEDIUM | LOW/INFO |
|---|---|---|---|---|
| Initial review | 1 | 3 | 6 | 7 |
| After fixes (re-review) | 0 | 0 (2 residual raised) | — | 2 |
| Final | 0 | 0 | 0 open | 2 accepted/documented |

## BLOCKER — RESOLVED

- **M11-DOM-01 — stale chunks/embeddings on version bump** (retrieval-correctness). The re-ingest re-processed changed content without purging old chunks; the embedding upsert (`ON CONFLICT DO NOTHING`) kept old-text vectors. **Fix:** `chunksRepository.deleteByDocumentId` before re-queue (cascades embeddings, verified at DDL `embeddings_chunk_id_chunks_id_fk ... ON DELETE cascade`). Threaded through `createOrReturnCached` + both race paths + all 3 routes. **Regression test** spies the purge (fires on bump, not on no-op).

## HIGH — all RESOLVED

- **CV-01 real-PG proof** — `documents-reingest-pg.integration.test.ts`: migration 0015 applied to live PG (version col verified), version bump 1→2 by raw SELECT, cross-tenant isolation. Operator ran 3/3 green.
- **CV-02 deleting-state resurrection** — 409 `document_deleting` guard **centralized** in `reingestWithVersionBump`, covering the pre-INSERT AND the external_id 23505 race-recovery path. Tests for both.
- **M11-TEST-01 `_mapRow`** — now asserts version + external_id (+ bumped case).

## MEDIUM — RESOLVED

- 202 (async re-processing) instead of 200; multipart external_id parity; `document.reingest.version_bumped` structured log; OpenAPI `oDoc` version + external_id; `document.failed` E2E emission test; negative-emission asserts on no-op / replay.

## Accepted / documented (not blocking)

- **M11-DOM-02 (INFO):** collection-scoped content-dedup can return a different-external_id doc for byte-identical content. Reworking the sha256 partial-unique index is out of M11 scope — documented in-code (Rule 3).
- **Deleting-guard TOCTOU (LOW):** status-read + update not a single atomic predicate (same accepted race class as sha256/idempotency axes); worker EC-3 self-abort is the backstop.

## CV-03 — false positive

SDK `Document` is imported from `@usetheo/rag/contract/document`, which carries `version`. No SDK change needed.

## Quality gates

- core 577 + api 778 green (2 consecutive stable runs); real-PG integration 3/3.
- `pnpm -r typecheck` clean; `pnpm --filter @usetheo/rag-api lint` 0 errors (5 pre-existing warnings).
- CHANGELOG updated; backward compat preserved (`document.status_changed` retained, version defaulted, existing idempotency axes unchanged).

## Reviewer disagreement (resolved)

The re-review surfaced a Claude-vs-Claude disagreement: the adversarial agent flagged 2 residuals (race-path deleting-guard + missing chunk-purge regression test) that the cross-validation agent rated LOW/mitigated. Both residuals were treated as real and fixed — the disagreement was the highest-value signal of the pass.

## Handoff

READY_TO_MERGE → `/release`.
