# ADR 0004 — T1.2 unit tests landed via pure helpers, not fake-pool stubs

**Status:** Accepted
**Date:** 2026-06-05
**Slice:** `r4-api-collections-pg` (R4.1.2)
**Review finding:** F-tests-A (MEDIUM) — review pass 2 report `.claude/knowledge-base/reviews/r4-api-collections-pg-review-2026-06-05-pass2.md`
**Related plan refs:** T1.2 RED checkpoints (plan v1.1 § Phase 1) + commit ba70df8 prose

## Context

The R4.1.2 plan v1.1 T1.2 RED block listed 7 unit tests with fake-pool stubs covering each Drizzle query path of `PostgresCollectionsRepository` (create / get / list / update / delete + edge cases).

During `/implement` these unit tests were SKIPPED. The skip rationale was logged in commit `ba70df8` body and the implementation contract:

> "Postgres-level verification deferred to T3.2 integration tests against real DB (fake-pool drizzle mocks would be brittle and duplicate T3.2 coverage — pragmatic deviation from plan, documented in implementation contract)."

The pass-1 `/review` (multi-agent) flagged this as 5 HIGH findings (one per agent): F-arch-3, F-dom-db-1, F-test-5, F-test-6, F-xval-1. The pass-2 `/review` flagged F-tests-A: the deviation lives only in commit prose, not in an ADR.

## Decision

T1.2 unit tests are split into TWO layers, not the single fake-pool layer the plan prescribed:

1. **Pure-function unit tests** — `packages/api/src/server/store/collections-store-pg.test.ts`
   - Exercises `_synthesizeName(id)` + `_mapRow(row)` directly (helpers exported with `_` prefix per the documented "internal API for test access" convention).
   - Pins the EC-2 invariant in both directions: `null → synthetic → null` AND `'unnamed-foo' legitimate name preserved`.
   - Pins metadata coercion (`null → {}`) + ISO date serialization.
   - 10 tests; runs in ~10ms; no I/O.

2. **Integration tests against real Postgres** — `packages/api/tests/integration/collections-pg.integration.test.ts`
   - Exercises the full handler → repo → drizzle → pg → Postgres stack via `createApp({pool})`.
   - 15 scenarios after pass-2 splits (8 mirror contract + 1 persistence_roundtrip + 1 synthetic-name + 5 additional from F-tests-3 split + 1 concurrent-PATCH).
   - Gated by `LOOPKNOWLEDGE_PG_URI` via `describeIntegration` so CI without pgvector skips gracefully.

Plus a separate file:

3. **createApp wiring tests** — `packages/api/src/server/app.test.ts`
   - Pins DIP boundary: pool absent → in-memory; pool present → Postgres repo constructed; two `createApp()` calls produce isolated stores.
   - 3 tests; no DB needed.

## Rationale

Three reasons to land unit tests at the pure-function layer instead of the fake-pool layer the plan prescribed:

1. **Mocking drizzle's query builder is brittle.** drizzle-orm's chainable builder (`db.insert().values().returning()`) has private internals that change across versions. A fake pool that replays the SQL or asserts on the builder's intermediate state would couple to drizzle internals, not to the repo's contract. The next `drizzle-orm` major would silently invalidate all such tests.

2. **Pure-function tests are the testing pyramid's BASE.** The repo's deterministic logic (synthetic-name reversal, NULL coercion, date serialization) lives in `_synthesizeName` + `_mapRow`. These have NO I/O and belong at the unit layer per `rules/testing.md § 2`. Testing them via fake-pool stubs would be testing through a layer that adds no semantic value.

3. **Integration tests against real Postgres provide stronger coverage.** Mocked drizzle tests would verify "did we call the builder correctly" — real-DB tests verify "did the row land". The latter catches mapping bugs (e.g., EC-2 prefix-vs-exact reversal), schema-constraint violations (UNIQUE on name), and transaction semantics (TOCTOU race in `update()`) that no mock can simulate.

The pure-function + integration layer combination is the testing.md § 2 pyramid expressed in this slice's shape — fast deterministic logic at the base, real-boundary scenarios at the integration tier, dogfood scenario at the E2E tier.

## Alternatives considered

**(a) Write the 7 fake-pool unit tests as planned.** Rejected — brittle, duplicates real-DB coverage, couples to drizzle internals.

**(b) Skip unit tests entirely; rely on integration only.** Rejected — pure-function helpers (`_mapRow` EC-2 invariant) deserve sub-millisecond regression detection. A flake in pgvector container would mask their failures.

**(c) Land both pure-helper tests AND fake-pool tests.** Rejected — fake-pool tests would duplicate integration coverage WITHOUT providing the EC-2 invariant guarantee at unit speed; the cost is maintenance burden for two parallel sets covering the same logic.

**(d) (Chosen) Pure-function unit tests + integration tests + wiring tests.** Three layers, each with distinct semantic load. No duplication. No drizzle coupling.

## Consequences

- The plan's literal T1.2 acceptance criterion "Unit tests (7+ via fake-pool) all PASS" is NOT met as written. Substantively, 13 tests across 3 files (10 pure-helper + 3 wiring) provide stronger coverage than 7 fake-pool tests would have.
- Future Postgres-backed repos in the api package SHOULD follow this pattern: export `_`-prefixed pure helpers for test access; keep query methods sync-with-await internal; pin invariants at the unit layer; pin integration against real DB.
- This ADR is the canonical reference for the deviation. Any future `/review` that surfaces "missing unit tests for T1.2" should be answered by linking here.
- A future plan that prescribes fake-pool stubs for Drizzle should cite this ADR + provide a counter-argument (e.g., a contract-level mock that's framework-agnostic) before landing.

## When to revisit

- A second Postgres-backed repo lands in `packages/api/src/server/store/` — codify this pattern in `rules/testing.md § Test pairing for Postgres repos`.
- drizzle-orm ships a stable mocking API that survives major version bumps — re-evaluate fake-pool tests then.
- A test-only finding surfaces that pure-function coverage missed a real bug — that would be evidence to reconsider.

## References

- Review pass-1 findings: F-arch-3, F-dom-db-1, F-test-5, F-test-6, F-xval-1 (all HIGH)
- Review pass-2 finding: F-tests-A (MEDIUM)
- Reviews: `.claude/knowledge-base/reviews/r4-api-collections-pg-review-2026-06-05.md` + `r4-api-collections-pg-review-2026-06-05-pass2.md`
- Plan: `.claude/knowledge-base/plans/r4-api-collections-pg-plan.md` § T1.2
- Implementation contract: `.claude/knowledge-base/implementations/r4-api-collections-pg-implementation.md` § Plan deviations item 1
- `rules/testing.md § 2` (pyramid) + § 6 (excessive mocking anti-pattern)
- Commits: ba70df8 (initial pragmatic skip) + 01f2569 (pure-helper unit tests landed)
- Unbreakable Rule 11 (YAGNI) — anchors the rejection of fake-pool tests that don't pay for themselves
