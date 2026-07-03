---
slug: ci-integration-gate
created_at: 2026-07-03
issue: 73
goal: Add a required CI job that provisions pgvector, applies the schema, and runs the 105-test integration suite (incl. the #60/#61 tenant-isolation guards) — plus a fail-loud guard so a required lane can never silently skip the suite — verified by a from-scratch local reproduction of the exact CI command sequence passing green and a unit test proving the guard throws.
---

# Plan: ci-integration-gate (issue #73)

## Goal

Close the CI-coverage gap where the entire `test:integration` suite (105 tests against real Postgres, incl. the invariant-2 tenant-isolation regression guards for #60/#61) is silently skipped in CI. Add (a) a required GitHub Actions job that provisions a pgvector service, applies the schema via `db:push`, and runs the integration suite; and (b) a **fail-loud guard** so that when a lane declares itself the integration lane (`REQUIRE_INTEGRATION=true`) but no DB is reachable, the suite FAILS instead of skipping — verified by a from-scratch local reproduction of the exact CI command sequence (fresh DB → `db:push` → `test:integration`) passing green, and a unit test asserting the guard throws.

## Context

Issue #73 (found in the #60/#61 verification review). `.github/workflows/` contains only `security-sast.yml` (semgrep) — no job runs `test:integration` with a DB. `describeIntegration` (`packages/api/tests/integration/_helpers/env.ts:9`) does `describe.skipIf(!hasDb)`, so without `LOOPKNOWLEDGE_PG_URI` the whole suite silently no-ops. A security regression guard (e.g. the #61 `AND c.workspace_id = $ws` predicate) that never runs in CI provides zero protection there — a regression would land green.

## Baseline Context

### Files that will be touched

| File | LoC | Role | Change |
|---|---|---|---|
| `.github/workflows/integration.yml` | 0 | CI | NEW — pgvector service + db:push + `test:integration` (required gate) |
| `packages/api/tests/integration/_helpers/env.ts` | 24 | integration gate | add `assertIntegrationDbAvailable` (fail-loud when `REQUIRE_INTEGRATION` set + no DB); keep `describe.skipIf` for local/no-DB |
| `packages/api/tests/integration/_helpers/env.test.ts` | 0 | NEW unit test | RED: the guard throws when required + no DB; no-op otherwise |

### Current mechanism (from DISCOVER)

- Schema is applied by `pnpm --filter looprag run db:push` (`packages/core/package.json:128`) — a node one-liner `CREATE EXTENSION IF NOT EXISTS vector` **then** `drizzle-kit push` (creates all tables).
- `getPool()` (`_helpers/db.ts:31-37`) additionally runs the raw-SQL `chunks.text_search` generated column + GIN index (idempotent) that `db:push` does not — so the retriever tests work.
- The integration suite does NOT require `OPENAI_API_KEY`: the only OpenAI-touching test (`worker-pipeline.integration.test.ts:93,149`) runs the worker with `OPENAI_API_KEY: undefined` deliberately. So pgvector + `LOOPKNOWLEDGE_PG_URI` is the only external dependency.
- Toolchain: `packageManager: pnpm@10.34.1`, `node >= 20` (local 22).
- The existing workflow triggers on `pull_request` + `push: [develop, main]`, `permissions: contents: read`.

### Architecture boundaries

CI config + a test-harness guard. No production source changes. `env.ts` is a test helper (not shipped). Per `rules/testing.md`, the integration lane is the real-DB boundary tier; this makes it enforced rather than optional.

### Glossary

- **`describeIntegration`** — the vitest gate that skips the integration suite when no DB.
- **`db:push`** — drizzle-kit schema push (creates the pgvector extension + all tables).
- **fail-loud guard** — refuse to silently skip when the lane is declared required.

## Prior Art & Related Work

- **Internal:** `.github/workflows/security-sast.yml` (the existing workflow shape — triggers, permissions). `_helpers/db.ts` (the schema-prep sequence to mirror). Sibling of #60/#61 (whose guards this protects).
- **External idiom:** GitHub Actions `services:` with a health-checked `pgvector/pgvector` container is the standard pattern for Postgres-backed CI. No external blueprint needed (Rule 3 — a `/discover` cycle would fabricate citations for a well-known CI idiom).

## ADRs

### ADR-1: a dedicated `integration.yml` workflow, not a job bolted onto `security-sast.yml`

**Decision:** a new `integration.yml` with its own `postgres` service job.

**Alternatives rejected:**
- *(A) Add the job to `security-sast.yml`.* Rejected — that workflow runs inside a `semgrep/semgrep` container (no Node/pnpm); mixing an unrelated concern + a different runtime into one workflow hurts cohesion (SRP). Separate workflows are the idiomatic GHA unit.
- *(B) Run integration in the same job as unit/contract.* Deferred/rejected — the integration lane needs a service container; keeping it a distinct job makes the required-gate boundary explicit and the failure attributable.

### ADR-2: fail-loud guard gated by an explicit `REQUIRE_INTEGRATION` flag (not always-on)

**Decision:** `describeIntegration` keeps `skipIf(!hasDb)` by default (local dev + the unit/contract lane run with no DB); a NEW `assertIntegrationDbAvailable(env)` throws at module load ONLY when `REQUIRE_INTEGRATION` is truthy AND no `LOOPKNOWLEDGE_PG_URI`. The CI integration job sets `REQUIRE_INTEGRATION=true`.

**Alternatives rejected:**
- *(A) Always throw when no DB.* Rejected — breaks local `pnpm test` and the unit/contract CI lane, which legitimately run without a DB (the skip is correct there). The flag scopes the loudness to the lane that promises DB coverage.
- *(B) Only add the workflow, no guard.* Rejected — if the service container ever fails to come up, the suite would skip and the job could still pass green (the exact silent-skip failure mode #73 is about). The guard makes a broken required lane loud.

## Dependency Graph

```
T1 (fail-loud guard + unit test)  ─┐
T2 (CI workflow YAML)             ─┤ (T2 sets REQUIRE_INTEGRATION, consumes T1's guard)
T3 (from-scratch local reproduction + evidence) depends on T1 + T2
```

## Phase 1: fail-loud guard

### T1.1 — `assertIntegrationDbAvailable` + unit test

#### Objective
A required integration lane can never silently skip.

#### Why this step (action + reasoning)
1. **What:** add `assertIntegrationDbAvailable(env = process.env)` to `env.ts` that throws a clear typed error when `env.REQUIRE_INTEGRATION` is truthy (and !== 'false') AND `env.LOOPKNOWLEDGE_PG_URI` is absent; call it at module load. `describeIntegration` still `skipIf(!hasDb)` for the non-required lanes.
2. **Why now:** without it, a misconfigured required lane (DB down) passes green with 0 tests — the silent-skip class #73 names.

#### Files to edit
```
packages/api/tests/integration/_helpers/env.ts — add + call assertIntegrationDbAvailable
packages/api/tests/integration/_helpers/env.test.ts — NEW unit test
```

#### Deep file dependency analysis
`env.ts` is imported by every integration test (`describeIntegration`). Throwing at module load when required-but-no-DB makes every file in the required lane fail loudly. The default path (no `REQUIRE_INTEGRATION`) is unchanged — local + unit/contract lanes still skip cleanly. The function takes an injected `env` so it is unit-testable without mutating `process.env`.

#### TDD

RED: test_guard_throws_when_required_and_no_db() — `assertIntegrationDbAvailable({ REQUIRE_INTEGRATION: 'true' })` throws with a message naming LOOPKNOWLEDGE_PG_URI + #73.
RED: test_guard_noop_when_required_and_db_present() — `({ REQUIRE_INTEGRATION: 'true', LOOPKNOWLEDGE_PG_URI: 'postgres://x' })` does NOT throw.
RED: test_guard_noop_when_not_required() — `({})` and `({ REQUIRE_INTEGRATION: 'false' })` do NOT throw (skip mode preserved).
GREEN: implement the guard.
REFACTOR: call it once at module top.
VERIFY: `pnpm --filter looprag-api test env.test`

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] The guard throws (naming `LOOPKNOWLEDGE_PG_URI` + issue #73) when `REQUIRE_INTEGRATION` is truthy and no DB — asserted.
- [ ] The guard is a no-op when not required OR when a DB is present — asserted (local/contract lanes unaffected).
- [ ] The existing integration suite still runs unchanged when `LOOPKNOWLEDGE_PG_URI` is set (no regression) — asserted by the full integration suite staying green.
- [ ] `pnpm -r typecheck` + `pnpm -r lint` clean.

#### DoD
- [ ] `pnpm --filter looprag-api test env.test` green; full integration suite (with DB) green.

## Phase 2: CI workflow

### T2.1 — `.github/workflows/integration.yml` (pgvector service + db:push + test:integration)

#### Objective
Every PR + push to develop/main runs the integration suite against a real pgvector, as a required gate.

#### Why this step (action + reasoning)
1. **What:** a new workflow: `postgres` service = `pgvector/pgvector:pg16` with a `pg_isready` health check; job env `LOOPKNOWLEDGE_PG_URI=postgres://postgres:postgres@localhost:5432/postgres` + `REQUIRE_INTEGRATION=true`; steps: checkout → pnpm/action-setup@v4 (10.34.1) → setup-node@v4 (node 22, pnpm cache) → `pnpm install --frozen-lockfile` → `pnpm --filter looprag build` → `pnpm --filter looprag run db:push` → `pnpm --filter looprag-api test:integration`.
2. **Why now:** this is the gate #73 requires; the guard (T1) makes a broken service loud.

#### Files to edit
```
.github/workflows/integration.yml — NEW
```

#### Deep file dependency analysis
`db:push` creates the extension + tables; the raw-SQL `text_search` column is applied idempotently by `getPool()` on first test connection (no extra CI step). Building `looprag` first matches the local flow (the api integration tests resolve `looprag/*` package exports). `REQUIRE_INTEGRATION=true` + the T1 guard turns a DB-not-ready run into a red build.

#### TDD
RED: (mechanical) the workflow does not exist → the suite never runs in CI (the #73 state).
GREEN: add the workflow; validate YAML parses; reproduce the exact command sequence locally against a FRESH database (T3.1).
VERIFY: `python3 -c "import yaml,sys; yaml.safe_load(open('.github/workflows/integration.yml'))"` + the T3 local reproduction.

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] `.github/workflows/integration.yml` exists, YAML-valid, triggers on `pull_request` + `push: [develop, main]`.
- [ ] It provisions a health-checked pgvector service, sets `LOOPKNOWLEDGE_PG_URI` + `REQUIRE_INTEGRATION=true`, and runs `db:push` then `pnpm --filter looprag-api test:integration`.
- [ ] Node 22 + pnpm 10.34.1 (matches `packageManager`).

#### DoD
- [ ] YAML validates; the from-scratch local reproduction (T3.1) is green.

## Failure scenarios

External I/O touched: the CI job's Postgres service (network) + the guard's env read.

| Dependency | Failure mode | How it's handled | Expected |
|---|---|---|---|
| pgvector service | container never becomes ready | service `health-cmd: pg_isready` + the T1 guard (REQUIRE_INTEGRATION) | job fails loudly (red), never green-with-skips |
| `LOOPKNOWLEDGE_PG_URI` | unset in the required lane | T1 `assertIntegrationDbAvailable` throws at module load | suite FAILS, not skips |

## Phase 3: from-scratch reproduction (evidence)

### T3.1 — Reproduce the exact CI sequence against a FRESH database

#### Objective
Prove the workflow's commands work from a clean state (the real CI scenario), not just against the pre-existing dev DB.

#### Why this step (action + reasoning)
1. **What:** create a brand-new empty database in the pgvector container; run `LOOPKNOWLEDGE_PG_URI=<fresh> pnpm --filter looprag run db:push`; then `LOOPKNOWLEDGE_PG_URI=<fresh> REQUIRE_INTEGRATION=true pnpm --filter looprag-api test:integration`; capture green. Also prove the guard: with `REQUIRE_INTEGRATION=true` and NO `LOOPKNOWLEDGE_PG_URI`, the suite fails (loud), not skips.
2. **Why now:** GitHub Actions can't be executed in this sandbox; the from-scratch local run is the equivalent evidence that the CI commands succeed on a clean DB.

#### Files to edit
```
(none — evidence capture only)
```

#### TDD
RED: (manual) before the workflow, the integration suite never runs in CI (skipped).
GREEN: (manual) fresh DB + db:push + test:integration → all green; guard fails-loud without a DB when required.
VERIFY: the captured command output.

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] Fresh-DB `db:push` + `test:integration` (REQUIRE_INTEGRATION=true) → all integration tests green (evidence captured).
- [ ] `REQUIRE_INTEGRATION=true` with no `LOOPKNOWLEDGE_PG_URI` → the suite FAILS loudly (evidence captured).

#### DoD
- [ ] Evidence pasted into the implementation summary.

## Coverage Matrix

| Goal / issue claim | Task(s) |
|---|---|
| CI job runs pgvector + db:push + test:integration (required) | T2.1, T3.1 |
| Required lane cannot silently skip (fail-loud) | T1.1, T3.1 |
| No regression to local/contract lanes (skip preserved) | T1.1 |
| From-scratch evidence the CI commands work | T3.1 |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| GitHub Actions can't be run in this sandbox → the actual CI run is unverified until pushed | Medium | reproduce the EXACT command sequence locally against a FRESH DB (T3.1); the workflow only wraps those commands + a standard pgvector service; the real run confirms on the PR | impl |
| pgvector image tag drift (pg16 vs pg17) | Low | pin `pgvector/pgvector:pg16`; the extension API used (`vector` type) is stable across those | impl |
| `db:push` (drizzle push) differs from committed migrations | Low | this is exactly what the local dev + existing test flow use (`db.ts:25`); parity with dev is the goal | impl |

## Unresolved Questions

- Whether the repo owner wants this marked a **required** status check (branch protection) — that is a GitHub repo-settings action outside the codebase; the workflow makes the job exist and go red on failure, and the PR surfaces it. Flagged for the owner; not blocking the code.

## Global DoD

- [ ] All phase DoDs green.
- [ ] `pnpm --filter looprag-api test env.test` + full `test:integration` (with DB) green; `pnpm -r typecheck` + `pnpm -r lint` clean.
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}.
- [ ] From-scratch local reproduction evidence captured (fresh DB green + guard fail-loud).
- [ ] YAML validates.
- [ ] CHANGELOG `[Unreleased]` updated; issue #73 commented with fix + evidence.
- [ ] `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

Run the guard unit test + the full integration suite (with DB) + the from-scratch reproduction + YAML validation. Not complete until a clean-DB `db:push` → `test:integration` passes green and the guard provably fails loud without a DB in the required lane.
