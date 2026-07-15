---
scenario: s021-scale-observability
milestone: v8-M7
date: 2026-07-15
verdict: DOGFOOD_PASS
surfaces: HTTP + Postgres + OpenAI (real, in-process app via dogfood runner)
---

# ROADMAP-v8 M7 — LIVE dogfood at scale + scale observability (s021)

**Verdict: DOGFOOD_PASS — 8/8 sub-cases, 0 failed, 0 regressions, score_cap 100 — reproduced across
2 consecutive runs (deterministic).** Real HTTP + real Postgres (`therag_pgvector`) + real OpenAI.
Run cost ≈ $0.005 · gqsr 1.00.

## What was proven LIVE

A bounded scale corpus (5 entity-dense computing-pioneers docs, LLM extraction gleanings=1) was ingested
end-to-end into ONE collection through the real API, then both halves of M7 were asserted against the
running system.

### (1) Scale observability — `GET /v1/analytics?collection_id=X` (the M7 endpoint)
All three scale signals observed **NON-ZERO** through the production analytics endpoint (values vary
per run as community detection is data-dependent; two confirming runs shown):

| signal | run A | run B | source column |
|---|---|---|---|
| `communities.total` | 6 | 21 | `graph_communities` |
| `corpus.chunks` | 4 | 4 | `chunks` |
| `extraction.tokens` | 7280 | 10041 | `SUM(graph_extraction_cache.tokens)` |

Sub-cases: `scale_regime_ready_communities_formed`, `scale_analytics_section_present`,
`scale_communities_nonzero`, `scale_corpus_chunks_nonzero`, `scale_extraction_tokens_nonzero` — all PASS.

### (2) M6 posture behavior
- `global_path_exercised_safe` — a `strategy:'global'` retrieval returns 200 and fail-closes SAFELY to
  vector when community reports don't resolve (`graphWithVectorFallback`) — never a 500 / dead-end. This
  is the shipped M6/M5 posture. Whether community reports resolve on a given run is recorded as the honest
  `global_reports_resolved` signal (False on these runs — the M5-DEFERRED `representativeDocument` fairness
  artifact: finer L1 communities out-rank level-0 by cosine but resolve to a source doc less often; that
  retriever fairness fix is M5 DEBT, explicitly out of M7 scope, so it is REPORTED not gated — Rule 3).
- `explicit_global_answer_nonempty` — `strategy:'global'` answer non-empty end-to-end (HTTP).
- `router_auto_selects_global_for_global_sensemaking` — with the OPT-IN router on (runner forces
  `LOOPKNOWLEDGE_QUERY_ROUTER=1`), a global-sensemaking question with NO explicit strategy auto-selects global
  (the DoD "global auto-selected" branch), while the committed M6 verdict keeps this OPT-IN, not a blanket
  production default (git-verified zero production default diff in M6).

## Security note (review F1, fixed)

The per-collection scale SQL is uniformly workspace-scoped. Review found the `chunks` count query was
scoped by `collection_id` only; it now filters `WHERE workspace_id = $1 AND collection_id = $2` (uniform
defense-in-depth). The real-pgvector integration test asserts a foreign workspace reading the same
`collection_id` sees ZERO for documents, chunks, communities, and extraction (no cross-tenant leak).

## Readiness signal (honesty note, Rule 3)

The scenario waits on the SCALE endpoint's `communities.total > 0` (the exact signal it asserts), not a
stricter all-docs-`ready` timing gate — community reports + the extraction cache are written incrementally
during extraction, before a doc flips to `ready`.

## Reproduce

```
# Clear stale pg-boss ingest jobs (a killed prior run leaves created/failed jobs that stall the worker):
docker exec therag_pgvector psql -U therag -d therag -c "delete from pgboss.job where name='ingest_document' and state in ('created','failed','active')"
LOOPKNOWLEDGE_PG_URI=postgresql://therag:therag@127.0.0.1:5433/therag \
LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1 \
DOGFOOD_SCENARIO_GLOB='scenarios/s021-scale-observability/scenario.ts' \
pnpm --filter looprag-api dogfood-run
```
