# Code-Quality Audit: fix-reingest-optimistic-concurrency (#71)

**Date:** 2026-07-03
**Mode:** plan-bound
**Verdict:** PASS
**Score cap:** 100
**hard_caps_triggered:** []
**soft_caps_triggered:** []

## Detectors

| Detector | Result |
|---|---|
| D1 — dead code (knip on @usetheo/rag-api) | clean — no unused export among the new symbols |
| D2 — symbol fabrication | none — every new symbol resolves (verified: `updateIfUnchanged`, `documentConflict`, `observedJobId`, `UpdateIfUnchangedOutcome`, `ExpectedDocumentState`) |
| D3 — cross-package wiring | new store method has 2 production callers (both PUT re-ingest handlers) + 5 integration tests + 3 contract tests |

## New-symbol wiring proof

- `DocumentsRepository.updateIfUnchanged` — called at `handlers/documents.ts:660` (/raw) + `:733` (/url); implemented in both the in-memory and PG stores; exercised by `documents-reingest-pg.integration.test.ts` (5) + `documents.contract.test.ts` (3).
- `documentConflict` — 2 call sites (409 mapper).
- `observedJobId` — 2 call sites.
- `UpdateIfUnchangedOutcome` / `ExpectedDocumentState` — consumed by both store impls, both handlers, and the doubles.

No dead code, no fabricated symbols. The plan-bound runner (`run_code_quality.py`) returned `PASS` (cap 100, empty findings); the monorepo root-manifest limitation was covered by a direct knip pass on the api package + a grep-based caller proof above.

## Gates

- `pnpm --filter @usetheo/rag-api test` → 861 passed | 3 todo
- `pnpm --filter @usetheo/rag-api test:integration` → 113 passed (real pgvector)
- `pnpm --filter @usetheo/rag-api typecheck` → 0 errors
- `pnpm --filter @usetheo/rag-api lint` → 0 errors (5 pre-existing warnings elsewhere)

## Handoff

PASS — clears the `/review` gate (verdict ∉ {FAIL_HARD, INVALID}).
