---
slug: rag-cache
generated_by: roadmap-feature
new_milestone_id: M9
date: 2026-06-24
status: completed
---

# Roadmap feature grill — rag-cache (M9)

## Q1 — What & why now?

A multi-layer, multi-tenant caching layer: embedding cache, exact answer/retrieval cache (with
invalidation on collection mutation), and an opt-in measured semantic cache. **Why now:** product
decision — for a RAG-as-a-Service product, repeated/similar queries across tenants are the norm and
the dominant per-`ask` cost is the LLM calls; a correctness-safe cache improves unit economics +
p95 (core RaaS value). Originally Tier 4 in the 2026-06-24 gap analysis; promoted to a milestone by
the product owner for RaaS importance.

## Q2 — Dependencies

M5 (analytics — target + carry hit/miss + savings signals) + M2 (eval) + M0 (faithfulness) for the
semantic-cache guardrail. All `[x]`. Independent of M7/M8.

## Q3 — Definition of Done

See ROADMAP.md § M9 (6 bullets): injectable `Cache` port + in-memory + shared (Redis/Postgres)
impl, per-tenant isolation, fail-open; embedding cache; exact answer/retrieval cache with
collection-epoch invalidation; opt-in semantic cache OFF-by-default gated by an M2 faithfulness
regression check; M5 extended with hit/miss + savings; `LOOPKNOWLEDGE_CACHE=off`; `/deps-audit` +
`pnpm -r` green + CHANGELOG + `/review` READY_TO_MERGE.

## Q4 — Top 2 (here: 4) NEW risks

1. Stale answers from bad invalidation (#1 hazard — breaks M0/M2 thesis) → collection cache-epoch
   bumped on every mutation + exact-key default.
2. Semantic cache serving a subtly-wrong answer (similarity ≠ same question) → OFF-by-default +
   tunable threshold + M2 faithfulness-regression gate before shipping enabled.
3. Multi-tenant key leakage → workspace-scoped keys + isolation test.
4. New infra dep (Redis) → `/deps-audit` + in-memory impl keeps single-node dep-free.

## Decisions captured

- Honest design stance: the THREE cache variants have different value/risk. Embedding cache = low
  value (embeddings cheap); exact answer cache = high value, needs invalidation; semantic cache =
  high value for RaaS but correctness hazard → opt-in + measured. Guardrails are non-negotiable.
- No out-of-scope overlap.
