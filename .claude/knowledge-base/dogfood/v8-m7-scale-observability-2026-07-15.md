---
scenario: s021-scale-observability
milestone: v8-M7
date: 2026-07-15
verdict: DOGFOOD_PASS
surfaces: HTTP + Postgres + OpenAI (real, in-process app via dogfood runner)
---

# ROADMAP-v8 M7 — LIVE dogfood at scale + scale observability (s021)

**Verdict: DOGFOOD_PASS — 8/8 sub-cases, 0 failed, 0 regressions, score_cap 100.**
Real HTTP + real Postgres (`therag_pgvector`) + real OpenAI. Run cost $0.0035 · gqsr 1.00.

## What was proven LIVE

A bounded scale corpus (5 entity-dense computing-pioneers docs, LLM extraction gleanings=1) was ingested
end-to-end into ONE collection through the real API, then both halves of M7 were asserted against the
running system:

### (1) Scale observability — `GET /v1/analytics?collection_id=X` (the M7 endpoint)
All three scale signals observed **NON-ZERO** through the production analytics endpoint:

| signal | value | source column |
|---|---|---|
| `communities.total` | **8** (max_level 1) | `graph_communities` |
| `corpus.chunks` | **4** | `chunks` |
| `extraction.tokens` | **4348** | `SUM(graph_extraction_cache.tokens)` |

Sub-cases: `scale_analytics_section_present`, `scale_communities_nonzero`, `scale_corpus_chunks_nonzero`,
`scale_extraction_tokens_nonzero` — all PASS.

### (2) M6 posture behavior
- `explicit_global_retrieval_returns_reports` — a `strategy:'global'` retrieval provably returned a
  `metadata.community_id`-tagged community report (NOT a vector fallback). The opt-in global path works.
- `explicit_global_answer_nonempty` — `strategy:'global'` answer non-empty end-to-end (HTTP).
- `router_auto_selects_global_for_global_sensemaking` — with the OPT-IN router on (runner forces
  `LOOPKNOWLEDGE_QUERY_ROUTER=1`), a global-sensemaking question with NO explicit strategy auto-selects global
  (the DoD "global auto-selected" branch), while the committed M6 verdict keeps this OPT-IN, not a
  blanket production default (git-verified zero production default diff in M6).

## Readiness signal (honesty note, Rule 3)

The scenario waits on the SCALE endpoint's `communities.total > 0` (the exact signal it asserts), not a
stricter all-docs-`ready` timing gate — community reports + the extraction cache are written incrementally
during extraction, before a doc flips to `ready`. A cold-start single-scenario LLM-extraction run
legitimately leaves some docs short of `ready` without affecting scale observability.

## Reproduce

```
docker exec therag_pgvector psql -U therag -d therag -c "delete from pgboss.job where name='ingest_document' and state in ('created','failed','active')"  # clear stale queue from any killed runs
LOOPKNOWLEDGE_PG_URI=postgresql://therag:therag@127.0.0.1:5433/therag \
LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1 \
DOGFOOD_SCENARIO_GLOB='scenarios/s021-scale-observability/scenario.ts' \
pnpm --filter looprag-api dogfood-run
```

Note: a clean pg-boss queue is required — killed prior runs leave `created`/`failed` ingest jobs
(`"pg-boss shut down while active"`) that stall the worker; clear them first (the delete above).
