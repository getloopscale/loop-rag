---
slug: rag-analytics
generated_by: roadmap-feature
milestone_id: M5
date: 2026-06-23
status: completed
trigger: Meilisearch feature cross-check (2026-06-23) — "Search analytics"
---

# Feature grill — M5 RAG query analytics (aggregate, privacy-first)

## Q1 — What is this feature and why now?

Persist **aggregate** per-retrieval/per-answer analytics (NEVER raw query text): volume, latency, token cost, empty-retrieval rate, and the distribution of `confidence`/faithfulness over time; expose a `GET /v1/analytics` summary. **Why now:** M2 made quality measurable *offline*; the live system emits only generic HTTP OTel spans (`observability.ts:48-71`) — no query-level or faithfulness telemetry, so a regression in grounded-answer rate or a spike in empty retrievals is invisible until a user complains. This is the operational half of the M2 thesis.

## Q2 — Dependencies?

**M2** — reuses the faithfulness/confidence concepts + the `Grader` signal it aggregates over time. (M0/M1 produce the `confidence`/grounded verdicts the analytics roll up, but M2 is the conceptual anchor.)

## Q3 — Definition of Done?

See ROADMAP.md § M5. Headline: per-event capture with **no raw query text** (timestamp, workspace, collection, strategy, top_k, result_count, empty_retrieval, latency, cost, confidence verdict); injectable `AnalyticsSink` (DIP) with Postgres impl + stub; `GET /v1/analytics` (RBAC-gated, workspace-scoped) returning windowed aggregates; documented retention/rollup; **fail-soft** (analytics failure never fails a retrieval/answer — same discipline as dogfood-run WARN-only).

## Q4 — Top 2 new risks?

1. **PII leakage via analytics** → mitigated by the hard "no raw query text" rule (only structural/numeric fields persisted; enforced in the event schema + a review check).
2. **Unbounded table growth + write-path latency** → mitigated by fail-soft async writes, the `LOOPKNOWLEDGE_ANALYTICS=off` disable flag, and documented retention/rollup.

## Scope decision (user, 2026-06-23)

Chosen: **Aggregate, no raw query text** (privacy-first; Postgres table + GET read endpoint; ties to M2). Raw-query-text option explicitly rejected to avoid a PII surface.
