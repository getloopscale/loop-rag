# Plan SEED: R1.4.x.2 — HNSW test hardening + cluster cleanup

> **Version 0.1 SEED — NOT YET IMPLEMENTABLE.** This plan is a SEED stub created post-`/review r1-4-x-1-review-caveats-cleanup` (2026-06-03) to absorb the **HNSW test robustness cluster** (F-1 CRITICAL + F-2/F-3/F-4/F-8 MAJOR) dismissed via ADR in the R1.4.x.1 review report. R1.4.x.1 was meant to be a polish slice; fixing the cluster inline would have caused scope blow-up. Will be promoted to a real `to-plan` invocation when R1.4.x.1 merges OR when R1.5 begins (whichever sooner).

## Status

**READY for promotion** — no external blockers. Trigger to advance:
- R1.4.x.1 merged via PR + tag `v0.0.0-rc.6` (allows R1.4.x.2 to build on a clean base)
- BEFORE R1.5 begins (R1.5 pipeline orchestrator's e2e gate depends on reliable HNSW + composer infrastructure)

## Source of caveats

Review report: `.claude/knowledge-base/reviews/r1-4-x-1-review-caveats-cleanup-review-2026-06-03.md`

The 5 cluster findings (1 CRITICAL + 4 MAJOR) all relate to the F-9 HNSW EXPLAIN test (`tests/integration/retrievers/vector-retriever.integration.test.ts:259-310`):

### F-1 CRITICAL (dismissed via ADR in R1.4.x.1 review)

`SET LOCAL enable_seqscan = off` outside an explicit transaction is a documented no-op in PostgreSQL. The subsequent `r.retrieve()` and `pool.query('EXPLAIN ...')` calls each acquire pooled connections without the setting. Test passes today ONLY because the planner organically chose HNSW for the 12-chunk corpus.

**Fix:** Acquire dedicated client via `pool.connect()`, run `BEGIN` → `SET LOCAL` → EXPLAIN → `ROLLBACK` in a `finally` block. Use `SET SESSION` on a borrowed `client` and `RESET` in afterEach as an alternative.

### F-2 MAJOR — EXPLAIN raw SQL duplicates production SQL

`tests/integration/retrievers/vector-retriever.integration.test.ts:293-300` hand-writes the SQL that mirrors but is NOT identical to `vector-retriever.ts:127-143` production emit. If production diverges (R2.1 adds JOINs, alias changes), the test keeps passing while production loses HNSW.

**Fix:** Extract `buildRetrieveSql(...)` helper consumed by BOTH production and the test, OR spy on `pool.query` to intercept the actual SQL the retriever issued.

### F-3 MAJOR — 12 chunks below HNSW selection threshold

pgvector planner cost model picks HNSW only when row count justifies setup cost. With 12 random-vector rows + no `ANALYZE`, planner heuristics may pick Seq Scan. Test asserts `hasHnswScan === true` — flaky against Postgres version drift.

**Fix:** Seed ≥1000 chunks AND run `ANALYZE chunks; ANALYZE embeddings;` post-seed. Document the threshold in test JSDoc.

### F-4 MAJOR — F-9 dogfood proof is grep-only, not behavioral

`scripts/dogfood-review-caveats-cleanup.sh:78` hits on LITERAL STRING `integration_uses_hnsw_index`. Dogfood metric=10 does NOT prove HNSW invariant; only test EXISTS. With `LOOPKNOWLEDGE_PG_URI` optional, test may not run on fresh contributor environment.

**Fix:** Invoke `npm run test:integration -- vector-retriever.integration` from dogfood script when `LOOPKNOWLEDGE_PG_URI` is set; emit soft warning otherwise. OR write a dedicated `dogfood-hnsw-verification.sh` that runs the integration test and parses the result.

### F-8 MAJOR — HNSW manual DDL not in `drizzle-kit push`

`src/vectorstore/migrations/0000_striped_bloodstorm.sql:92-93` declares `embeddings_vector_hnsw` as a manual `CREATE INDEX IF NOT EXISTS` because drizzle-kit doesn't natively emit pgvector index DDL. Fresh test environment via `npm run db:push` produces schema WITHOUT HNSW index → F-9 test FAILS. Verified by reproduction in /review wiring agent.

**Fix:** Add `tests/integration/_helpers/db.ts` setup that runs idempotent `CREATE INDEX IF NOT EXISTS` on first connect. OR update `npm run db:push` to apply manual statements after drizzle-kit. OR add a CONTRIBUTING.md note.

## Provisional scope (to be refined post-promotion)

- `tests/integration/retrievers/vector-retriever.integration.test.ts` — F-1 fix (transaction wrap), F-2 fix (extracted SQL helper OR spy interception), F-3 fix (≥1000 chunks + ANALYZE)
- `src/retrievers/vector-retriever.ts` (or sibling) — F-2 may require `buildRetrieveSql()` extraction
- `tests/integration/_helpers/db.ts` — F-8 fix (idempotent HNSW CREATE on first connect)
- `scripts/dogfood-review-caveats-cleanup.sh` OR new `dogfood-hnsw-verification.sh` — F-4 fix (behavioral, not grep)
- CONTRIBUTING.md (NEW or extend) — document drizzle-kit + manual DDL pattern

## Provisional dogfood gate

`hnsw_test_robustness_passed = 5` where 5 = F-1 fix verified by transaction wrap + F-2 fix verified by extracted helper / spy + F-3 fix verified by row count threshold + F-4 fix verified by behavioral dogfood + F-8 fix verified by fresh-DB reproduction.

## Triggers for promotion to real plan

1. R1.4.x.1 merged via PR + tag `v0.0.0-rc.6`
2. BEFORE R1.5 promotion to real plan (R1.5 pipeline orchestrator depends on reliable HNSW)
3. Trigger sequence: `/to-plan r1-4-x-2-hnsw-test-hardening` → edge-case-plan → deps-audit → plan-confidence → implement → dogfood-validate → review

## Non-cluster R1.4.x.1 caveats deferred elsewhere (NOT in this plan)

The R1.4.x.1 /review surfaced 7 OTHER MAJOR findings outside the HNSW cluster. They are NOT in this SEED's scope:

- **F-5 MAJOR — ParamBuilder em `_internal/` mas público**: deferred to R1.5 prep OR sibling cleanup
- **F-6 MAJOR — `vi.mock` module-level couples 30+ tests**: deferred to test-isolation cleanup
- **F-7 MAJOR — CHANGELOG 3× Added + 3× Changed em [Unreleased]**: deferred to a docs hygiene PR
- **F-9 MAJOR — Tokenizer dispose contract diverge from Embedder**: deferred to R1.5 prep (Tokenizer is consumed by R1.5 multi-consumer pattern)

These 4 MAJOR may be addressed individually OR rolled into R1.5 scope depending on R1.5 plan author's judgment.
