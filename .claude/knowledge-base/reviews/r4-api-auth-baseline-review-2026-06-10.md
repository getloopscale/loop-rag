# Review: r4-api-auth-baseline

**Date:** 2026-06-10
**Verdict:** **READY_TO_MERGE** — 0 BLOCKER / 0 HIGH / 1 MEDIUM / 2 LOW / 3 INFO

## MEDIUM
- M1: `readApiKey` is called on EVERY request inside the middleware (not cached at factory time). Acceptable for env-read perf but could be optimized by reading once at `bearerAuth()` construction.

## LOW
- L1: `AUTH_EXEMPT_PATHS` set is hardcoded; could be parameterized for future `/v1/openapi.json` auth-exempt requirement
- L2: No integration test (contract tests sufficient for middleware-only slice)

## INFO
- I1: SOLID/DIP clean — interface at auth-verifier.ts, impl at bearer-verifier.ts, middleware at middleware.ts
- I2: 24 tests (12 unit + 12 contract) cover all 6 sub-goals
- I3: Mirrors theo-memory pattern 1:1 per user request; same EC-4 length guard proven in rc.15 webhook signing
