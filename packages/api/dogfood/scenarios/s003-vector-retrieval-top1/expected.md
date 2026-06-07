# s003-vector-retrieval-top1 — Expected outcomes (PLACEHOLDER)

Vector retrieval against a real corpus ingested end-to-end via the worker
pipeline (rc.12 unlock). Validates the `POST /v1/retrievals` surface
ahead of the answer endpoint (R4.1.5).

**Status:** placeholder slot per `packages/api/ROADMAP.md` gates-table
convention. `scenario.ts` ships in follow-up slice
`r4-api-dogfood-vector-retrieval` once a gold-corpus fixture + cost
budget for OpenAI embeddings are agreed.

## Why this slot exists now

R4.1.4 absorbed the Goal SMART at the integration-test level
(`packages/api/tests/integration/retrievals-pg.integration.test.ts`):
5 chunks seeded via `pipeline.ingest` + identical-text query →
`results.length === 5` AND `results[0].score > 0.7`. That gate is
deterministic (stub embedder + same text ⇒ cosine = 1.0) and proves the
HTTP→retriever→pgvector wiring works.

The dogfood gate is one level higher: it requires a real OpenAI
embedder, a non-trivial corpus, and measurable `latency_p95 < 500ms`.
Because that scenario costs USD per run and depends on consensus on
the gold-corpus shape, it is **deferred but slot-reserved** to keep the
evolutive scenario catalog complete (per
`.claude/rules/cycle-dogfood-run.md § Pre-conditions`).

## Sub-cases (planned — NOT YET SHIPPED)

| # | Name                              | What it will prove                                                                                |
|---|-----------------------------------|---------------------------------------------------------------------------------------------------|
| 1 | `top1_score_above_threshold`      | POST retrieval with semantic query → `results[0].score > 0.7` against a gold corpus               |
| 2 | `top_k_default_returns_5`         | Omitting `top_k` → response carries exactly 5 results (D2 default)                                |
| 3 | `keyword_strategy_returns_501`    | POST with `strategy: 'keyword'` → 501 `strategy_not_implemented` (D1 strategy gate)               |
| 4 | `filter_unsupported_op_returns_422` | POST with `filter: {$not: ...}` → 422 `unsupported_operator` (D3 7-op MVP allow-list)            |
| 5 | `latency_p95_under_500ms`         | 20 concurrent retrievals against warm HNSW index → p95 < 500ms                                    |
| 6 | `persistence_roundtrip_chunks`    | env-gated by `SLICE_SLUG=r4-api-retrievals` — raw `SELECT chunks` confirms corpus reached the DB  |

## Verdict matrix (planned)

- All 6 PASS → `outcome: pass`
- Any sub-case fails → `outcome: partial` or `fail`
- Sub-case 5 caps verdict at `DOGFOOD_PASS_WITH_CAVEATS` per
  `dogfood-run-golden-rule.md § 2` when `latency_p95 ∈ [500ms, 1000ms]`
- Sub-case 6 is skipped-as-passed when `SLICE_SLUG` is NOT in
  `PG_BOUND_SLUGS` (no LOOPKNOWLEDGE_PG_URI, no DB roundtrip possible)

## Deferred from this slice (R4.1.4 plan T6.1)

- `scenario.ts` itself — needs gold-corpus fixture committed to repo OR
  a deterministic seeding ritual the runner can re-execute idempotently
- `latency_p95` measurement infra — needs `performance.now()` ledger in
  `runner.ts` per-scenario (currently only per-run `duration_ms`)
- OpenAI cost ceiling for this scenario — needs project-level
  `DOGFOOD_USD_CAP` policy (per `dogfood-run-golden-rule.md § 2`
  `dogfood_run_cost_high` soft-cap; default unset)

## How it will run (once scenario.ts ships)

```bash
SLICE_SLUG=r4-api-retrievals \
LOOPKNOWLEDGE_PG_URI=postgresql://therag:therag@localhost:5433/therag \
OPENAI_API_KEY=sk-... \
  pnpm --filter looprag-api dogfood-run
```

## Cross-references

- R4.1.4 plan: `.claude/knowledge-base/plans/r4-api-retrievals-plan.md`
  (T6.1 declares this placeholder; Coverage Matrix row #11)
- Integration-level Goal evidence (already MET):
  `packages/api/tests/integration/retrievals-pg.integration.test.ts`
- Sibling scenario template: `../s002-document-ingest-async/expected.md`
- ROADMAP gate row: `packages/api/ROADMAP.md` § Gates por fatia
- Dogfood-run cycle SoT: `.claude/rules/cycle-dogfood-run.md`
- WARN-only invariant: `.claude/rules/dogfood-run-golden-rule.md § 4`
