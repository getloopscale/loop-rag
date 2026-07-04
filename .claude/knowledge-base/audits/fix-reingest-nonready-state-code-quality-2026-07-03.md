# Code-Quality Audit: fix-reingest-nonready-state (#74)

**Date:** 2026-07-03
**Mode:** plan-bound
**Verdict:** PASS
**Score cap:** 100
**hard_caps_triggered:** []

## Detectors

| Detector | Result |
|---|---|
| D1 — dead code | clean — the removed `_validateStateTransition` has zero remaining references (comment refs cleaned); all new symbols have production callers |
| D2 — symbol fabrication | none — `assertTransition`, `documentDeleting`, `enqueueFreshIngestJob`, `rejectIfIllegalTransition` all resolve |
| D3 — cross-package wiring | new symbols wired: assertTransition (2 store callers), documentDeleting (2 handler sites), enqueueFreshIngestJob (2 handler sites), rejectIfIllegalTransition (2 in-memory sites) |

## Refactor hygiene

- Removed the now-dead `_validateStateTransition` wrapper + its duplicate unit block; `assertTransition`/`canTransition` in the state machine are the single tested authority.
- `canTransition` import dropped from the PG store (only `assertTransition` used); stale doc comments updated in both stores + the pg test header.

## Gates

- `pnpm --filter @usetheo/rag-api test` → 865 passed | 3 todo
- `pnpm --filter @usetheo/rag-api test:integration` → 118 passed (real pgvector)
- `pnpm --filter @usetheo/rag-api typecheck` → 0 errors
- `pnpm --filter @usetheo/rag-api lint` → 0 errors (5 pre-existing warnings elsewhere)

## Handoff

PASS — clears the /review gate (verdict ∉ {FAIL_HARD, INVALID}).
