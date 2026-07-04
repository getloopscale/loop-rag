# Implementation: ci-integration-gate (issue #73)

**Date:** 2026-07-03
**Plan:** `.claude/knowledge-base/plans/ci-integration-gate-plan.md`
**Issue:** #73
**Commits:** `8058d78` (fix) → `4af49b0` (review fixes) on `develop`

## What changed

The 105-test integration suite (incl. the #60/#61 tenant-isolation regression guards) was never run in CI. Added:

| File | Change |
|---|---|
| `.github/workflows/integration.yml` (NEW) | pgvector/pgvector:pg16 service (health-checked) → pnpm install → `db:push:ci` → `test:integration`, on every PR + push. node 22, pnpm 10.34.1, `concurrency` per ref, `permissions: contents: read`. No core build (exports resolve to source). |
| `packages/core/package.json` | new `db:push:ci` = `db:push` + `drizzle-kit push --force` (non-interactive). |
| `packages/api/tests/integration/_helpers/env.ts` | `assertIntegrationDbAvailable(env)` — throws at module load when `REQUIRE_INTEGRATION` is truthy + no `THEORAG_PG_URI`; `describeIntegration` skip preserved for non-required lanes. |
| `env.test.ts` (NEW) | 3 unit tests for the guard. |
| `webhooks-document-created` + `webhooks-outbox` integration tests | replaced inline `describe.skip` gates with the shared `describeIntegration` (explicit fail-loud coverage). |

## From-scratch evidence (the exact CI command sequence, reproduced locally)

GitHub Actions cannot run in this sandbox; the equivalent evidence is a from-scratch reproduction of the workflow's commands against a **fresh** database (a brand-new empty DB, not the pre-existing dev DB):

```
# fresh empty DB
CREATE DATABASE ci_repro2;          → 0 tables
# CI step: schema
pnpm --filter @usetheo/rag run db:push:ci   → [✓] Changes applied → 17 tables
# CI step: integration suite (fresh DB, no core build, REQUIRE_INTEGRATION=true)
pnpm --filter @usetheo/rag-api test:integration
   → Test Files 25 passed (25) · Tests 108 passed (108)
```

**Fail-loud guard proven:**
```
REQUIRE_INTEGRATION=true + NO THEORAG_PG_URI
   → ⎯ Failed Suites 25 ⎯   Error: REQUIRE_INTEGRATION is set but THEORAG_PG_URI is missing … (issue #73)
NO flag + no DB (backward-compat)
   → Test Files 1 passed | 24 skipped   Tests 3 passed | 105 skipped   (clean skip, local/contract lanes unaffected)
```

**No-core-build proof (review CI-F1):** the 108-green run above used NO `pnpm --filter @usetheo/rag build` — `@usetheo/rag`'s package `exports` map targets `./src/**`, so vitest transpiles source and the tests never load `dist/`. Dropping the build step removes a wrong-reason-red coupling.

**Non-interactive schema proof:** plain `db:push` prompts for a TTY (`Interactive prompts require a TTY`) → fails in CI; `db:push:ci` (`--force`) applies the schema non-interactively on a fresh DB (no data to lose).

## Honesty note

The actual GitHub Actions run is unverified until the workflow is pushed (it runs on the PR). The local reproduction executes the exact same commands the workflow wraps, against a real pgvector, from a clean DB — the strongest achievable local evidence. Stated in the plan Drawbacks.

## Wiring triad

- **Caller:** the workflow invokes the real `db:push:ci` + `test:integration` scripts; the guard is called at `env.ts` module load by every integration file.
- **Integration test:** the from-scratch reproduction IS the integration proof; the guard has its own unit test.
- **Runtime signal:** a broken required lane fails RED with the #73 error message (observable in CI logs).
