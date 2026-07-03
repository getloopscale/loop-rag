# Implementation Summary — ingest-robustness (M11)

**Plan:** `.claude/knowledge-base/plans/ingest-robustness-plan.md` (SHIPPABLE 98.0)
**Blueprint:** `.claude/knowledge-base/discoveries/blueprints/ingest-robustness-blueprint.md` (SHIPPABLE 99.4)
**Milestone:** M11 — Ingest robustness pack
**Commits:** `92d206e` (T1.1/T2.1), `cbcb3c8` (T2.2/T3.1/T4), `e66f69c` + `2fd16cf` (review fixes)
**Verdict:** READY_TO_MERGE (2026-07-03)

## What shipped

An EXTEND-not-reinvent milestone on the shipped ingest + webhook infra.

1. **Document `version` counter** (ADR D1) — `documents.version integer NOT NULL DEFAULT 1`, migration `0015_document_version`, additive/metadata-only on PG ≥ 11 (proven applied to real PG). Surfaced on the response contract, SDK (via core import), and OpenAPI (`oDoc`).
2. **`external_id` first-class + re-ingest** (ADR D2) — `external_id` was dormant (accepted at the API contract but dropped at the store boundary — INSERT NULLed it, `_mapRow` ignored it). Now threaded end-to-end (raw + url + multipart). Re-ingest by `(collection_id, external_id)`: unchanged content = idempotent no-op; changed content = update-in-place + `version += 1` + purge stale chunks + re-queue + emit `document.version_created` + `202 X-Reingest`. llama-index `_handle_upserts` pattern, workspace-scoped. 23505 race recovery on the external_id index.
3. **Granular signed webhooks** (ADR D3) — `document.ready` / `document.failed` / `document.version_created` ADDED alongside the retained `document.status_changed`. `statusTransitionToEventTypes` returns a list; `version_created` wired at the composition root to the shipped signed enqueuer.

## Wiring triad (per task)

| Task | Caller | Integration test | Observability |
|---|---|---|---|
| T1.1 version | `_mapRow` + in-memory create + response serializer | `documents-store.test.ts`, `documents-store-pg.test.ts`, real-PG integration | `version` on every doc response |
| T2.1 store methods | handler `createOrReturnCached` | `documents-store.test.ts` + real-PG isolation test | — |
| T2.2 re-ingest | 3 route handlers | `documents-reingest.contract.test.ts` (8) + real-PG (3) | `X-Reingest` header + `document.reingest.version_bumped` log line + `document.version_created` webhook |
| T3.1 granular events | worker `recordStatusTransition` + composition root | `webhook-delivery-writer.test.ts` (ready + failed) + version_created enqueue E2E | signed webhook deliveries |
| T4.1/T4.2 | matrix + isolation | contract 3-axis matrix + real-PG cross-tenant | — |

## Review findings resolved

1 BLOCKER + 3 HIGH + several MEDIUM from `/review` (5 agents), all closed:

- **BLOCKER (M11-DOM-01):** version-bump left stale chunks/embeddings (embedding upsert is `ON CONFLICT DO NOTHING`) → retrieval-correctness bug. Fixed: `deleteByDocumentId` before re-queue (cascades embeddings, verified at DDL `ON DELETE cascade`). Regression test spies the purge.
- **HIGH (CV-01):** no real-PG proof. Fixed: `documents-reingest-pg.integration.test.ts` — migration applied to live PG, version bump 1→2 by raw SELECT, cross-tenant isolation.
- **HIGH (CV-02):** re-ingest resurrected a `deleting` doc. Fixed: 409 `document_deleting` guard centralized in `reingestWithVersionBump` (covers pre-INSERT + race-recovery paths); tests for both.
- **HIGH (M11-TEST-01):** `_mapRow` didn't assert version/external_id. Fixed.
- **MEDIUM:** 202 for the async bump; multipart external_id parity; observability log; OpenAPI version; document.failed E2E; negative-emission asserts.
- **CV-03 (SDK version):** false positive — SDK imports `Document` from the core contract which carries version.

## Accepted limitations (Rule 3 honesty)

- **DOM-02:** content-dedup is collection-scoped (`documents_collection_sha256_unique`). A re-ingest of `external_id=X` with content byte-identical to a sibling `external_id=Y` returns Y as cached; X is not created. Reworking the collection-scoped content-uniqueness index is out of M11 scope. Documented in-code.
- **Deleting-guard TOCTOU:** the status check + update are not a single atomic SQL predicate (same accepted race class as the sha256/idempotency axes); the worker EC-3 self-abort is the backstop.

## Test totals

core 577 + api 778 (+ real-PG integration 3/3 with `LOOPKNOWLEDGE_PG_URI` set) green; typecheck clean; 0 lint errors.

## Note (not M11-caused)

One flaky occurrence observed of 4 pre-existing tests (per-verb-scope collections / retrievals / answers / documents-retry) under parallel load; not reproducible in 2 subsequent full runs. Pre-existing test-isolation noise, unrelated to M11 files. `[NEEDS-REPRO]` — not filed (inconsistent).
